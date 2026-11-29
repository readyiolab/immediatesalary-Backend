const {
  db, moment, TABLES, APPLICATION_STATUS, logAdminActivity, logAdminActivityBatch,
  calculateLoanDetails, formatPagination, ledgerService, rabbitmqService, eventService,
  sendDisbursementEmail, sendLoanDisbursedEmail, maskMobile, maskPAN, maskAccountNumber,
  MESSAGE_TYPES, queryLib,
} = require('../shared/shared');
const {
  crypto, path, productService, redis, enrichSelfieRecord, enrichKycRecord, enrichMediaField,
  normalizeEmail, assertPersonalEmailAvailableForUser, resolveApplicationRef, clearCache,
  assignLeadIds, assignLoanAccountNumber, shouldIssueLoanAccount, autoAssignCreditManagers,
  assignCreditManager, canFillApplication, s3Service, validateUploadFile,
  repeatCustomerExists, REPEAT_CUSTOMER_EXISTS, REPEAT_CUSTOMER_FILTER_EXISTS, REPEAT_FILTER_HINT,
  ADMIN_DOC_COLUMNS, ADMIN_LOAN_APP_COLUMNS,
} = require('../shared/loanShared');
const {
  APP_DETAIL_L1, APP_DETAIL_TTL_MS, APP_DETAIL_REDIS_TTL_SEC,
  STATUS_COUNTS_L1, STATUS_COUNTS_TTL_MS,
  ROLE_VIEW_STATUSES_L1, ROLE_VIEW_STATUSES_TTL_MS,
  appDetailCacheKey, clearApplicationDetailCache,
} = require('../applications/applicationCache');

module.exports = {
  async updateSalaryDate(targetUserId, nextSalaryDate, adminId) {
    const profile = await db.select(TABLES.USER_PROFILES, 'next_salary_date', 'user_id = ?', [targetUserId]);
    if (!profile) {
      throw new Error('User profile not found');
    }

    await db.update(TABLES.USER_PROFILES, { next_salary_date: nextSalaryDate }, 'user_id = ?', [targetUserId]);

    await logAdminActivity(
      adminId,
      'OVERRIDE_SALARY_DATE',
      'tbl_user_profiles',
      targetUserId,
      targetUserId,
      { next_salary_date: profile.next_salary_date },
      { next_salary_date: nextSalaryDate }
    );

    return { nextSalaryDate };
  },

  async getAllRepayments(filters) {
    const { status, search, page = 1, limit = 10, sortBy = 'created_at', sortOrder = 'DESC' } = filters;
    const searchTerm = String(search || '').trim();
    const hasSearch = Boolean(searchTerm);

    const pageLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const offset = (pageNum - 1) * pageLimit;

    const allowedSort = ['id', 'created_at', 'amount', 'due_date', 'status'];
    const sortField = allowedSort.includes(sortBy) ? sortBy : 'created_at';
    const sortDir = String(sortOrder || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const whereParts = ['1=1'];
    const whereParams = [];

    if (status && status !== 'all') {
      whereParts.push('r.status = ?');
      whereParams.push(status);
    }

    let needsUserJoin = false;
    let needsProfileJoin = false;
    let needsLoanJoin = false;

    if (hasSearch) {
      const digits = searchTerm.replace(/\D/g, '');
      const upper = searchTerm.toUpperCase();
      const compact = searchTerm.replace(/[\s\-+]/g, '');

      if (/^\d{10,12}$/.test(compact)) {
        needsUserJoin = true;
        whereParts.push('u.mobile LIKE ?');
        whereParams.push(`%${digits}`);
      } else if (/^(BL|LN|APP|LEAD|LM|LAN|CUS)/i.test(searchTerm) || /^[A-Z]{2}-[A-Z0-9-]+$/i.test(searchTerm)) {
        needsLoanJoin = true;
        whereParts.push('(l.loan_account_number LIKE ? OR l.lead_id LIKE ? OR CAST(l.id AS CHAR) = ?)');
        whereParams.push(`${upper}%`, `${upper}%`, searchTerm);
      } else if (/^[A-Z0-9]{8,}$/i.test(searchTerm) && !/\s/.test(searchTerm)) {
        whereParts.push('(r.utr_number LIKE ? OR r.transaction_id LIKE ?)');
        whereParams.push(`${upper}%`, `${upper}%`);
      } else {
        needsUserJoin = true;
        needsProfileJoin = true;
        needsLoanJoin = true;
        const q = `%${searchTerm}%`;
        whereParts.push(
          '(up.full_name LIKE ? OR u.mobile LIKE ? OR r.transaction_id LIKE ? OR l.loan_account_number LIKE ? OR l.lead_id LIKE ? OR r.utr_number LIKE ? OR CAST(l.id AS CHAR) LIKE ?)'
        );
        whereParams.push(q, q, q, q, q, q, q);
      }
    }

    const whereClause = `WHERE ${whereParts.join(' AND ')}`;

    // ID page: repayments only when filter columns live on r; join only when search needs them
    const idJoins = [];
    if (needsUserJoin || needsProfileJoin) {
      idJoins.push(`JOIN ${TABLES.USERS} u ON r.user_id = u.id`);
    }
    if (needsProfileJoin) {
      idJoins.push(`LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id`);
    }
    if (needsLoanJoin) {
      idJoins.push(`JOIN ${TABLES.LOAN_APPLICATIONS} l ON r.loan_application_id = l.id`);
    }

    const idFrom = `FROM ${TABLES.REPAYMENTS} r ${idJoins.join(' ')}`;
    const countFrom = hasSearch
      ? idFrom
      : `FROM ${TABLES.REPAYMENTS} r`;

    const idSql = `
      SELECT r.id
      ${idFrom}
      ${whereClause}
      ORDER BY r.${sortField} ${sortDir}
      LIMIT ? OFFSET ?
    `;
    const countSql = `SELECT COUNT(*) as total ${countFrom} ${whereClause}`;

    const [idRows, countRow] = await Promise.all([
      db.queryAll(idSql, [...whereParams, pageLimit, offset]),
      db.query(countSql, whereParams),
    ]);

    const totalCount = Number(countRow?.total || 0);
    const ids = (idRows || []).map((row) => row.id);

    let data = [];
    if (ids.length > 0) {
      const placeholders = ids.map(() => '?').join(',');
      // Hydrate only the page IDs (deferred join) — preserve ID-page order
      const hydrateSql = `
        SELECT r.id, r.loan_application_id, r.user_id, r.emi_number, r.amount, r.due_date, r.status,
               r.transaction_id, r.paid_at, r.created_at, r.utr_number, r.screenshot_path,
               r.payment_date, r.payment_mode, r.rejection_reason,
               up.full_name as user_name, u.mobile,
               l.lead_id, l.loan_account_number
        FROM ${TABLES.REPAYMENTS} r
        JOIN ${TABLES.USERS} u ON r.user_id = u.id
        LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
        JOIN ${TABLES.LOAN_APPLICATIONS} l ON r.loan_application_id = l.id
        WHERE r.id IN (${placeholders})
        ORDER BY FIELD(r.id, ${placeholders})
      `;
      data = await db.queryAll(hydrateSql, [...ids, ...ids]);
    }

    // Staff-recorded collections keep their reference no. and screenshot on the punch, not the repayment
    const punchByRepayment = new Map();
    if (data.length > 0) {
      const repaymentIds = data.map((r) => r.id);
      const punchPlaceholders = repaymentIds.map(() => '?').join(',');
      const punches = await db.queryAll(
        `SELECT cp.repayment_id, cp.reference_no, cp.proof_url, cp.collection_date
         FROM ${TABLES.COLLECTION_PUNCHES} cp
         JOIN (
           SELECT repayment_id, MAX(id) AS id
           FROM ${TABLES.COLLECTION_PUNCHES}
           WHERE status = 'approved' AND repayment_id IN (${punchPlaceholders})
           GROUP BY repayment_id
         ) latest ON latest.id = cp.id`,
        repaymentIds
      );
      for (const p of punches || []) {
        punchByRepayment.set(Number(p.repayment_id), p);
      }
    }

    // Latest Easebuzz gateway txn per repayment (covers website public_repayment channel)
    const gatewayByRepayment = new Map();
    if (data.length > 0) {
      const repaymentIds = data.map((r) => r.id);
      const ph = repaymentIds.map(() => '?').join(',');
      const gatewayRows = await db.queryAll(
        `SELECT pt.repayment_id, pt.merchant_txnid, pt.easebuzz_id, pt.amount, pt.status,
                pt.payment_mode, pt.response_payload, pt.updated_at, pt.created_at
         FROM ${TABLES.PAYMENT_TRANSACTIONS} pt
         JOIN (
           SELECT repayment_id, MAX(id) AS id
           FROM ${TABLES.PAYMENT_TRANSACTIONS}
           WHERE repayment_id IN (${ph}) AND provider = 'easebuzz'
           GROUP BY repayment_id
         ) latest ON latest.id = pt.id`,
        repaymentIds
      ).catch(() => []);
      for (const g of gatewayRows || []) {
        let source = null;
        try {
          const payload =
            typeof g.response_payload === 'string'
              ? JSON.parse(g.response_payload)
              : g.response_payload;
          source = payload?.source || null;
        } catch {
          source = null;
        }
        if (!source && String(g.merchant_txnid || '').startsWith('IRP')) {
          source = 'public_repayment';
        }
        gatewayByRepayment.set(Number(g.repayment_id), {
          merchantTxnid: g.merchant_txnid,
          easebuzzId: g.easebuzz_id,
          amount: g.amount,
          status: g.status,
          paymentMode: g.payment_mode,
          source,
          at: g.updated_at || g.created_at,
        });
      }
    }

    const mappedData = data.map((r) => {
      const punch = punchByRepayment.get(Number(r.id));
      const gateway = gatewayByRepayment.get(Number(r.id));
      // Collection proofs live in the private repayments bucket; the browser opens this URL directly
      const staffProofUrl = !r.screenshot_path && punch?.proof_url
        ? s3Service.resolveAccessibleUrl(punch.proof_url) || punch.proof_url
        : null;
      // Follows whoever supplied the screenshot, so the frontend opens it the right way
      let proofSource = null;
      if (r.screenshot_path) proofSource = 'customer';
      else if (staffProofUrl) proofSource = 'staff_collection';
      else if (gateway?.source === 'public_repayment') proofSource = 'public_repayment';
      else if (r.utr_number) proofSource = 'customer';
      else if (punch) proofSource = 'staff_collection';
      return {
        id: r.id,
        loanApplicationId: r.loan_application_id,
        userId: r.user_id,
        fullName: r.user_name,
        mobile: r.mobile,
        applicationNumber: r.loan_account_number || r.lead_id || null,
        leadId: r.lead_id || null,
        loanAccountNumber: r.loan_account_number || null,
        emiNumber: r.emi_number,
        amount: r.amount,
        dueDate: r.due_date,
        status: r.status,
        transactionId: r.transaction_id || gateway?.merchantTxnid || null,
        utrNumber: r.utr_number || punch?.reference_no || gateway?.easebuzzId || gateway?.merchantTxnid || null,
        screenshotPath: r.screenshot_path || staffProofUrl || null,
        paymentDate: r.payment_date || punch?.collection_date || gateway?.at || null,
        proofSource,
        paymentMode: r.payment_mode || gateway?.paymentMode || null,
        paymentChannel: gateway?.source || null,
        gatewayTxnStatus: gateway?.status || null,
        easebuzzTxnId: gateway?.merchantTxnid || null,
        paidAt: r.paid_at,
        createdAt: r.created_at,
        rejectionReason: r.rejection_reason || null,
      };
    });

    return {
      repayments: mappedData,
      pagination: {
        total: totalCount,
        totalCount,
        page: pageNum,
        limit: pageLimit,
        totalPages: Math.ceil(totalCount / pageLimit) || 1,
      },
    };
  },

  async updateRepaymentDueDate(repaymentId, dueDate, adminId) {
    const { ensureNotSunday } = require('../../../../utils/date/indiaCalendar');
    const repayment = await db.select(TABLES.REPAYMENTS, 'due_date, user_id', 'id = ?', [repaymentId]);
    if (!repayment) {
      throw new Error('Repayment not found');
    }

    const normalizedDueDate = ensureNotSunday(dueDate);
    if (!normalizedDueDate) {
      throw new Error('Invalid repayment due date');
    }

    await db.update(TABLES.REPAYMENTS, { due_date: normalizedDueDate }, 'id = ?', [repaymentId]);

    await logAdminActivity(
      adminId,
      'OVERRIDE_REPAYMENT_DUE_DATE',
      'tbl_repayments',
      repaymentId,
      repayment.user_id,
      { due_date: repayment.due_date },
      { due_date: normalizedDueDate }
    );

    return { dueDate: normalizedDueDate };
  },

  async overrideRepaymentStatus(repaymentId, status, adminId) {
    const repayment = await db.select(TABLES.REPAYMENTS, 'id, status, loan_application_id, user_id, amount', 'id = ?', [repaymentId]);
    if (!repayment) {
      throw new Error('Repayment not found');
    }

    const oldStatus = repayment.status;
    const updateData = {
      status,
      verified_by: adminId,
      verified_at: moment().format('YYYY-MM-DD HH:mm:ss')
    };

    if (status === 'paid') {
      updateData.paid_at = moment().format('YYYY-MM-DD HH:mm:ss');
    }

    await db.update(TABLES.REPAYMENTS, updateData, 'id = ?', [repaymentId]);

    // Ledger Posting: Repayment (Cash up, Asset down)
    if (status === 'paid' && oldStatus !== 'paid') {
      await ledgerService.postBalancedEntry({
        transactionId: `REPAY-ADM-${repaymentId}-${Date.now()}`,
        loanId: repayment.loan_application_id,
        userId: repayment.user_id,
        entryType: 'REPAYMENT',
        adminId,
        ipAddress: null, // Passing null since overrideRepaymentStatus doesn't receive ipAddress
        postings: [
          { accountName: 'Cash_At_Bank', accountType: 'asset', debit: repayment.amount, description: 'Repayment verified by admin' },
          { accountName: 'Loan_Receivable', accountType: 'asset', credit: repayment.amount, description: 'Principal repayment' }
        ]
      });

      // Record Event Stream: Repayment Verified
      await eventService.recordEvent({
        eventType: 'REPAYMENT_VERIFIED',
        targetTable: TABLES.LOAN_APPLICATIONS,
        targetId: repayment.loan_application_id,
        adminId,
        payload: {
          repaymentId,
          amount: repayment.amount,
          newStatus: status
        }
      });
    }

    await logAdminActivity(
      adminId,
      'OVERRIDE_REPAYMENT_STATUS',
      'tbl_repayments',
      repaymentId,
      repayment.user_id,
      { status: oldStatus },
      { status }
    );

    if (status === 'paid' && oldStatus !== 'paid') {
      const loanClosureService = require('../../../loan/services/closure/loanClosureService');
      await loanClosureService.tryCloseLoanIfFullyPaid(repayment.loan_application_id, {
        remarkLine: 'Auto-resolved via admin override',
      });
    }

    return { status };
  },
};
