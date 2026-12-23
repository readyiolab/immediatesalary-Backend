const {
  db, moment, TABLES, APPLICATION_STATUS, logAdminActivity, logAdminActivityBatch,
  calculateLoanDetails, formatPagination, ledgerService, rabbitmqService, eventService,
  sendDisbursementEmail, sendLoanDisbursedEmail, maskMobile, maskPAN, maskAccountNumber,
  MESSAGE_TYPES, queryLib,
} = require('../shared/shared');
const {
  crypto, path, productService, redis, enrichSelfieRecord, enrichKycRecord, enrichMediaField,
  normalizeEmail, assertPersonalEmailAvailableForUser, resolveApplicationRef, clearCache,
  assignLeadIds, assignLoanAccountNumber, shouldIssueLoanAccount, publicLoanRef, autoAssignCreditManagers,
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
const { snapshotLoanBookFields } = require('../../../mis/services/loanBookSnapshotService');
const { calendarDaysBetween, indiaTodayISO, ensureNotSunday } = require('../../../../utils/date/indiaCalendar');
const { isEsignComplete, assertEsignCompleted } = require('../../../../utils/loan/esignCompletion');

function assertMandateReadyForDisbursal(application, { allowDisbursed = false } = {}) {
  const status = application?.application_status;
  if (allowDisbursed && status === APPLICATION_STATUS.DISBURSED) return;
  const mandate = String(application?.mandate_status || '').toLowerCase();
  if (mandate !== 'registered') {
    throw new Error(
      'e-Mandate must be registered before disbursement. Complete Step 6 EMI auto-debit first.'
    );
  }
  if (status !== APPLICATION_STATUS.PAYMENT_PENDING) {
    throw new Error(
      `Cannot disburse until e-mandate is complete (payment_pending). Current status: ${status}.`
    );
  }
}

/** F3 + F0: fraud hold and bank↔mandate fingerprint must pass before queue/punch. */
async function assertPreDisbursementFraudGates(application) {
  if (!application?.id) throw new Error('Application required for fraud gate');
  const fraudDetectionService = require('../../../../services/fraud/fraudDetectionService');
  await fraudDetectionService.assertNoOpenFraudHold(application.id);

  const { assertBankMatchesMandate } = require('../../../../services/fraud/bankMandateGate');
  await assertBankMatchesMandate(application.id, application.user_id);

  // Fresh pre-disburse evaluation (persists assessment)
  await fraudDetectionService.evaluate({
    userId: application.user_id,
    loanApplicationId: application.id,
    stage: 'pre_disbursement',
    context: {},
  }).then(async (result) => {
    if (result.isHold || result.isBlock) {
      await fraudDetectionService.assertNoOpenFraudHold(application.id);
    }
  });
}

/** Non-critical follow-up work: runs after the HTTP response; failures never affect the caller. */
function runAfterResponse(label, fn) {
  setImmediate(() => {
    Promise.resolve()
      .then(fn)
      .catch((err) => console.error(`[Punch:bg] ${label} failed:`, err?.message || err));
  });
}

async function sendDisbursedNotification(application, disbursalAmount) {
  const [user, profile, fresh] = await Promise.all([
    db.select(TABLES.USERS, 'email', 'id = ?', [application.user_id]),
    db.select(TABLES.USER_PROFILES, 'full_name, personal_email', 'user_id = ?', [application.user_id]),
    db.select(TABLES.LOAN_APPLICATIONS, 'lead_id, loan_account_number', 'id = ?', [application.id]),
  ]);
  const userEmail = profile?.personal_email || user?.email;
  if (!userEmail) return;
  const userName = profile?.full_name || 'User';
  const loanRef = publicLoanRef({ ...application, ...(fresh || {}) });
  const queued = rabbitmqService.publishNotification(MESSAGE_TYPES.LOAN_DISBURSED, {
    userEmail,
    userName,
    applicationNumber: loanRef,
    amount: disbursalAmount,
  });
  if (!queued) {
    await sendLoanDisbursedEmail(userEmail, userName, loanRef, disbursalAmount);
  }
}

async function rewardPendingReferral(userId) {
  const referral = await db.select('tbl_referrals', 'id', 'referred_id = ? AND status = ?', [userId, 'pending']);
  if (referral) {
    await db.update('tbl_referrals', { status: 'rewarded', discount_amount: 500.0 }, 'id = ?', [referral.id]);
  }
}

module.exports = {
  /**
   * Queue a loan for the disbursal sheet (bank export). Does NOT mark disbursed,
   * create EMIs, or post ledger — that happens on punch via confirmDisbursement.
   */
  async prepareDisbursement(applicationId, adminId, options = {}) {
    const { batchId = null, ipAddress = null, skipMandateCheck = false } = options;
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, lead_id, loan_account_number, principal_amount, approved_amount, total_deductions, disbursement_amount, application_status, mandate_status, esign_status',
      'id = ?',
      [applicationId]
    );
    if (!application) throw new Error('Application not found');

    if (application.application_status === APPLICATION_STATUS.DISBURSED) {
      const existingDisb = await db.select(
        TABLES.DISBURSEMENTS,
        'id, amount, utr_number, bank_reference_no, disbursed_at, status, sheet_status',
        'loan_application_id = ? AND status = ? ORDER BY id DESC LIMIT 1',
        [applicationId, 'success']
      );
      return {
        alreadyDisbursed: true,
        applicationId,
        disbursementId: existingDisb?.id || null,
        message: 'Loan already disbursed',
      };
    }

    const priorSuccessCount = await db.count(
      TABLES.DISBURSEMENTS,
      'loan_application_id = ? AND status = ?',
      [applicationId, 'success']
    );
    if (priorSuccessCount > 0) {
      await db.update(
        TABLES.LOAN_APPLICATIONS,
        {
          application_status: APPLICATION_STATUS.DISBURSED,
          customer_status: APPLICATION_STATUS.DISBURSED,
          internal_status: APPLICATION_STATUS.DISBURSED,
          disbursed_at: moment().format('YYYY-MM-DD HH:mm:ss'),
          updated_at: moment().format('YYYY-MM-DD HH:mm:ss'),
        },
        'id = ?',
        [applicationId]
      );
      await assignLoanAccountNumber(applicationId).catch((e) => console.error('[LAN] already disbursed sync:', e.message));
      await snapshotLoanBookFields(applicationId).catch((e) => console.error('[LoanBook] snapshot sync:', e.message));
      return {
        alreadyDisbursed: true,
        applicationId,
        message: 'Disbursement record already exists; application status synced',
      };
    }

    await assertEsignCompleted(application);

    if (!skipMandateCheck) {
      assertMandateReadyForDisbursal(application);
    }

    await assertPreDisbursementFraudGates(application);

    const existingQueued = await db.select(
      TABLES.DISBURSEMENTS,
      'id, amount, status, sheet_status, batch_id',
      "loan_application_id = ? AND status IN ('queued','initiated','processing') AND COALESCE(sheet_status, 'queued') IN ('queued','exported') ORDER BY id DESC LIMIT 1",
      [applicationId]
    );
    if (existingQueued) {
      if (batchId && !existingQueued.batch_id) {
        await db.update(TABLES.DISBURSEMENTS, { batch_id: batchId }, 'id = ?', [existingQueued.id]);
      }
      return {
        alreadyQueued: true,
        applicationId,
        disbursementId: existingQueued.id,
        message: 'Already queued on disbursal sheet',
      };
    }

    const bankDetails = await db.select(
      TABLES.DISBURSAL_BANK_DETAILS,
      'id, user_id, is_verified, is_manual_verified, penny_drop_status, bank_name, account_number, account_number_masked, ifsc_code',
      'user_id = ? AND is_primary = 1',
      [application.user_id]
    );
    if (!bankDetails) throw new Error('No bank details found for user');

    if (
      !bankDetails.is_verified &&
      !bankDetails.is_manual_verified &&
      bankDetails.penny_drop_status !== 'success'
    ) {
      throw new Error('Bank account not verified');
    }

    const disbursalAmount =
      application.disbursement_amount ||
      (application.approved_amount - (application.total_deductions || 0));
    const transactionId = 'TXN' + Date.now() + '-' + applicationId;

    const result = await db.insert(TABLES.DISBURSEMENTS, {
      loan_application_id: applicationId,
      user_id: application.user_id,
      disbursal_bank_id: bankDetails.id,
      batch_id: batchId,
      amount: disbursalAmount,
      transaction_id: transactionId,
      payment_mode: 'imps',
      status: 'queued',
      sheet_status: 'queued',
    });

    await logAdminActivity(
      adminId,
      'QUEUE_DISBURSEMENT',
      'tbl_disbursements',
      result.insertId,
      application.user_id,
      { status: application.application_status },
      { status: 'queued', batchId },
      ipAddress
    );

    return {
      success: true,
      queued: true,
      applicationId,
      disbursementId: result.insertId,
      amount: disbursalAmount,
      transactionId,
    };
  },

  /**
   * Batch queue for disbursal sheet — set-based reads/writes (no per-app N+1).
   */
  async prepareDisbursementBatch(applicationIds, adminId, options = {}) {
    const { batchId = null, ipAddress = null } = options;
    const ids = [...new Set((applicationIds || []).map((id) => parseInt(id, 10)).filter(Boolean))];
    if (ids.length === 0) return { queued: [], errors: [], skipped: [] };

    const placeholders = ids.map(() => '?').join(',');
    const applications = await db.queryAll(
      `SELECT id, user_id, lead_id, loan_account_number, principal_amount, approved_amount,
              total_deductions, disbursement_amount, application_status, mandate_status,
              esign_status, payout_hold,
              EXISTS (
                SELECT 1 FROM ${TABLES.ESIGN_DOCUMENTS} ed
                WHERE ed.loan_application_id = ${TABLES.LOAN_APPLICATIONS}.id
                  AND ed.document_type IN ('loan_agreement', 'combined_agreement')
                  AND LOWER(COALESCE(ed.esign_status, '')) IN ('signed', 'completed', 'success')
              ) AS has_signed_esign
       FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE id IN (${placeholders})`,
      ids
    );
    const appById = new Map((applications || []).map((a) => [Number(a.id), a]));
    const userIds = [...new Set((applications || []).map((a) => a.user_id).filter(Boolean))];

    let banksByUser = new Map();
    if (userIds.length) {
      const userPh = userIds.map(() => '?').join(',');
      const banks = await db.queryAll(
        `SELECT id, user_id, is_verified, is_manual_verified, penny_drop_status,
                bank_name, account_number, account_number_masked, ifsc_code
         FROM ${TABLES.DISBURSAL_BANK_DETAILS}
         WHERE user_id IN (${userPh}) AND is_primary = 1`,
        userIds
      );
      banksByUser = new Map((banks || []).map((b) => [Number(b.user_id), b]));
    }

    const existingDisbs = await db.queryAll(
      `SELECT id, loan_application_id, amount, status, sheet_status, batch_id, user_id
       FROM ${TABLES.DISBURSEMENTS}
       WHERE loan_application_id IN (${placeholders})
         AND (
           status = 'success'
           OR status IN ('queued','initiated','processing')
           OR sheet_status IN ('queued','exported','punched')
         )`,
      ids
    );
    const disbByApp = new Map();
    for (const d of existingDisbs || []) {
      const key = Number(d.loan_application_id);
      if (!disbByApp.has(key)) disbByApp.set(key, d);
    }

    const queued = [];
    const errors = [];
    const skipped = [];
    const auditEntries = [];
    const reattachIds = [];
    const toInsert = [];
    const baseTs = Date.now();

    for (let i = 0; i < ids.length; i += 1) {
      const applicationId = ids[i];
      const application = appById.get(applicationId);
      if (!application) {
        errors.push({ applicationId, error: 'Application not found' });
        continue;
      }
      if (Number(application.payout_hold) === 1) {
        errors.push({ applicationId, error: 'Application is on hold' });
        continue;
      }

      if (application.application_status === APPLICATION_STATUS.DISBURSED) {
        skipped.push({ applicationId, reason: 'Already disbursed' });
        continue;
      }

      try {
        if (!isEsignComplete(application)) {
          throw new Error(
            'Customer must sign the loan agreement before the application can be queued, exported, or disbursed.'
          );
        }
        assertMandateReadyForDisbursal(application);
        await assertPreDisbursementFraudGates(application);
      } catch (err) {
        errors.push({ applicationId, error: err.message });
        continue;
      }

      const existing = disbByApp.get(applicationId);
      if (existing?.status === 'success') {
        skipped.push({ applicationId, reason: 'Disbursement already successful' });
        continue;
      }
      if (existing && ['queued', 'initiated', 'processing'].includes(existing.status)) {
        if (batchId && !existing.batch_id) {
          reattachIds.push(existing.id);
        }
        queued.push({
          applicationId,
          disbursementId: existing.id,
          amount: Number(existing.amount || 0),
          alreadyQueued: true,
        });
        continue;
      }

      const bankDetails = banksByUser.get(Number(application.user_id));
      if (!bankDetails) {
        errors.push({ applicationId, error: 'No bank details found for user' });
        continue;
      }
      if (
        !bankDetails.is_verified &&
        !bankDetails.is_manual_verified &&
        bankDetails.penny_drop_status !== 'success'
      ) {
        errors.push({ applicationId, error: 'Bank account not verified' });
        continue;
      }

      const disbursalAmount =
        application.disbursement_amount ||
        (application.approved_amount - (application.total_deductions || 0));
      const transactionId = `TXN${baseTs}-${applicationId}-${i}`;

      toInsert.push({
        applicationId,
        userId: application.user_id,
        bankId: bankDetails.id,
        amount: disbursalAmount,
        transactionId,
        appStatus: application.application_status,
      });
    }

    if (reattachIds.length && batchId) {
      const rePh = reattachIds.map(() => '?').join(',');
      await db.query(
        `UPDATE ${TABLES.DISBURSEMENTS}
         SET batch_id = ?
         WHERE id IN (${rePh}) AND batch_id IS NULL`,
        [batchId, ...reattachIds]
      );
    }

    if (toInsert.length) {
      await db.insertAll(
        `INSERT INTO ${TABLES.DISBURSEMENTS}
          (loan_application_id, user_id, disbursal_bank_id, batch_id, amount,
           transaction_id, payment_mode, status, sheet_status)
         VALUES ${toInsert.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(',')}`,
        toInsert.flatMap((row) => [
          row.applicationId,
          row.userId,
          row.bankId,
          batchId,
          row.amount,
          row.transactionId,
          'imps',
          'queued',
          'queued',
        ])
      );

      const txnIds = toInsert.map((r) => r.transactionId);
      const txnPh = txnIds.map(() => '?').join(',');
      const inserted = await db.queryAll(
        `SELECT id, loan_application_id, amount, transaction_id, user_id
         FROM ${TABLES.DISBURSEMENTS}
         WHERE transaction_id IN (${txnPh})`,
        txnIds
      );
      const byTxn = new Map((inserted || []).map((d) => [d.transaction_id, d]));

      for (const row of toInsert) {
        const disb = byTxn.get(row.transactionId);
        if (!disb) {
          errors.push({ applicationId: row.applicationId, error: 'Failed to queue disbursement' });
          continue;
        }
        queued.push({
          applicationId: row.applicationId,
          disbursementId: disb.id,
          amount: Number(disb.amount || row.amount),
        });
        auditEntries.push({
          adminId,
          actionType: 'QUEUE_DISBURSEMENT',
          targetTable: 'tbl_disbursements',
          targetId: disb.id,
          targetUserId: row.userId,
          oldData: { status: row.appStatus },
          newData: { status: 'queued', batchId },
          ipAddress,
        });
      }
    }

    if (auditEntries.length) {
      await logAdminActivityBatch(auditEntries).catch((e) =>
        console.error('[Disbursement] batch audit failed:', e.message)
      );
    }

    return { queued, errors, skipped };
  },

  /**
   * Confirm bank payout after punch (reference no + date). Creates EMI schedule,
   * flips loan to disbursed, posts ledger, DSA commission, and email.
   */
  async confirmDisbursement(disbursementId, adminId, options = {}) {
    const {
      bankReferenceNo,
      disbursalDate,
      remark = null,
      ipAddress = null,
    } = options;

    const ref = String(bankReferenceNo || '').trim().toUpperCase();
    if (!ref || ref.length < 5) {
      throw new Error('Valid bank reference / UTR number is required');
    }

    const startedAt = Date.now();
    let phaseStart = startedAt;
    const timings = { dupCheck: 0, core: 0, ledger: 0 };

    const disbursement = await db.select(TABLES.DISBURSEMENTS, '*', 'id = ?', [disbursementId]);
    if (!disbursement) throw new Error('Disbursement not found');

    if (disbursement.status === 'success' && disbursement.sheet_status === 'punched') {
      return {
        alreadyDisbursed: true,
        applicationId: disbursement.loan_application_id,
        disbursementId,
        message: 'Already punched and disbursed',
      };
    }

    if (!['queued', 'initiated', 'processing', 'exported'].includes(disbursement.status) &&
        !['queued', 'exported'].includes(disbursement.sheet_status || '')) {
      if (disbursement.status === 'success') {
        return {
          alreadyDisbursed: true,
          applicationId: disbursement.loan_application_id,
          disbursementId,
          message: 'Already disbursed',
        };
      }
      throw new Error(`Cannot punch disbursement in status ${disbursement.status}/${disbursement.sheet_status}`);
    }

    phaseStart = Date.now();
    // utf8mb4_unicode_ci compares case-insensitively and ignores trailing spaces, so plain
    // equality matches the normalized ref while staying on idx_disb_bank_ref / idx_disb_utr.
    const [dup] = await db.queryAll(
      `SELECT id FROM ${TABLES.DISBURSEMENTS}
       WHERE (bank_reference_no = ? OR utr_number = ?)
         AND status = 'success' AND id != ? LIMIT 1`,
      [ref, ref, disbursementId]
    );
    timings.dupCheck = Date.now() - phaseStart;
    phaseStart = Date.now();
    if (dup) {
      throw new Error(`Bank reference already used for disbursement #${dup.id}`);
    }

    const applicationId = disbursement.loan_application_id;
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, lead_id, loan_account_number, principal_amount, approved_amount, total_repayment_amount, total_deductions, disbursement_amount, due_date, tenure_days, approved_tenure_months, approved_interest_rate, applied_interest_rate_daily, fee_breakdown, application_status, mandate_status, esign_status',
      'id = ?',
      [applicationId]
    );
    if (!application) throw new Error('Application not found');

    assertMandateReadyForDisbursal(application, { allowDisbursed: true });
    if (application.application_status !== APPLICATION_STATUS.DISBURSED) {
      await assertEsignCompleted(application);
      await assertPreDisbursementFraudGates(application);
    }

    if (application.application_status === APPLICATION_STATUS.DISBURSED) {
      const effectiveDate = disbursalDate || moment().format('YYYY-MM-DD');
      await db.update(
        TABLES.DISBURSEMENTS,
        {
          status: 'success',
          sheet_status: 'punched',
          bank_reference_no: ref,
          utr_number: ref,
          disbursal_date: effectiveDate,
          disbursal_remark: remark,
          punched_by: adminId,
          punched_at: moment().format('YYYY-MM-DD HH:mm:ss'),
          disbursed_at: moment().format('YYYY-MM-DD HH:mm:ss'),
        },
        'id = ?',
        [disbursementId]
      );
      try {
        const camService = require('../cam/camService');
        await camService.syncCamFromLoanTerms(applicationId, {
          disbursalDate: effectiveDate,
        }, adminId);
      } catch (camErr) {
        console.warn('[Disbursement] CAM sync error on already disbursed punch:', camErr.message);
      }
      return {
        alreadyDisbursed: true,
        applicationId,
        disbursementId,
        message: 'Application already disbursed; punched row synced',
      };
    }

    const existingEmi = await db.count(TABLES.REPAYMENTS, 'loan_application_id = ?', [applicationId]);
    const disbursalAmount = parseFloat(disbursement.amount);
    const principal = application.approved_amount || application.principal_amount;
    const bankDetails = await db.select(
      TABLES.DISBURSAL_BANK_DETAILS,
      'id',
      'id = ?',
      [disbursement.disbursal_bank_id]
    );

    const punchDate = disbursalDate
      ? moment(disbursalDate).format('YYYY-MM-DD')
      : moment().format('YYYY-MM-DD');
    const punchTs = moment().format('YYYY-MM-DD HH:mm:ss');

    await db.update(
      TABLES.DISBURSEMENTS,
      {
        status: 'success',
        sheet_status: 'punched',
        bank_reference_no: ref,
        utr_number: ref,
        disbursal_date: punchDate,
        disbursal_remark: remark,
        punched_by: adminId,
        punched_at: punchTs,
        disbursed_at: punchTs,
      },
      'id = ?',
      [disbursementId]
    );

    try {
      if (existingEmi === 0) {
        let annualRate = application.approved_interest_rate;
        if (!annualRate && application.applied_interest_rate_daily) {
          annualRate = application.applied_interest_rate_daily * 365;
        }
        if (!annualRate) annualRate = 12;

        const userProfile = await db.select(
          TABLES.USER_PROFILES,
          'next_salary_date',
          'user_id = ?',
          [application.user_id]
        );
        const nextSalaryDate = userProfile?.next_salary_date;

        let tenureDays = application.tenure_days || 30;
        if (nextSalaryDate) {
          const actualDays = calendarDaysBetween(indiaTodayISO(), nextSalaryDate);
          if (actualDays > 0) tenureDays = actualDays;
        }

        const isBulletRepayment = tenureDays <= 80;

        if (isBulletRepayment) {
          let totalRepayment;
          if (application.total_repayment_amount && parseFloat(application.total_repayment_amount) > 0) {
            totalRepayment = Math.ceil(parseFloat(application.total_repayment_amount));
          } else {
            const dailyRate = annualRate / 365;
            const interestAmount = principal * (dailyRate / 100) * tenureDays;
            totalRepayment = Math.ceil(principal + interestAmount);
          }

          let dueDate;
          if (
            application.due_date &&
            moment(application.due_date).isValid() &&
            moment(application.due_date).isAfter(moment())
          ) {
            dueDate = moment(application.due_date).format('YYYY-MM-DD');
          } else {
            dueDate = nextSalaryDate
              ? moment(nextSalaryDate).add(3, 'days').format('YYYY-MM-DD')
              : moment().add(tenureDays, 'days').format('YYYY-MM-DD');
          }
          dueDate = ensureNotSunday(dueDate);

          await db.insert(TABLES.REPAYMENTS, {
            loan_application_id: applicationId,
            user_id: application.user_id,
            emi_number: 1,
            amount: totalRepayment,
            principal_component: principal,
            interest_component: Math.max(0, totalRepayment - principal),
            due_date: dueDate,
            status: 'pending',
          });
        } else {
          const tenureMonths = application.approved_tenure_months || Math.ceil(tenureDays / 30);
          const monthlyRate = annualRate / 100 / 12;
          let emiAmount;

          if (monthlyRate === 0) {
            emiAmount = Math.ceil(principal / tenureMonths);
          } else {
            emiAmount = Math.ceil(
              (principal * monthlyRate * Math.pow(1 + monthlyRate, tenureMonths)) /
                (Math.pow(1 + monthlyRate, tenureMonths) - 1)
            );
          }

          const emiRows = [];
          for (let i = 1; i <= tenureMonths; i++) {
            emiRows.push([
              applicationId,
              application.user_id,
              i,
              emiAmount,
              ensureNotSunday(moment().add(i, 'months').format('YYYY-MM-DD')),
              'pending',
            ]);
          }

          if (emiRows.length > 0) {
            const emiPlaceholders = emiRows.map(() => '(?, ?, ?, ?, ?, ?)').join(',');
            await db.insertAll(
              `INSERT INTO ${TABLES.REPAYMENTS} (loan_application_id, user_id, emi_number, amount, due_date, status) VALUES ${emiPlaceholders}`,
              emiRows.flat()
            );
          }
        }
      }

      await db.update(
        TABLES.LOAN_APPLICATIONS,
        {
          application_status: APPLICATION_STATUS.DISBURSED,
          customer_status: APPLICATION_STATUS.DISBURSED,
          internal_status: APPLICATION_STATUS.DISBURSED,
          disbursed_at: punchTs,
          updated_at: punchTs,
        },
        'id = ?',
        [applicationId]
      );
      try {
        const camService = require('../cam/camService');
        await camService.syncCamFromLoanTerms(applicationId, {
          disbursalDate: punchDate,
          tenureDays: application.tenure_days || tenureDays,
          approvedAmount: application.approved_amount || application.principal_amount,
          roiPct: application.applied_interest_rate_daily,
        }, adminId);
      } catch (camErr) {
        console.warn('[Disbursement] CAM sync error on confirmDisbursement:', camErr.message);
      }
      try {
        const statusAuditService = require('../../../loan/services/journey/statusAuditService');
        await statusAuditService.logApplicationStatusChange({
          applicationId,
          previousStatus: application.application_status,
          newStatus: APPLICATION_STATUS.DISBURSED,
          adminId,
          userId: application.user_id,
          reason: 'Disbursement confirmed',
        });
      } catch (auditErr) {
        console.error('[Disbursement] status audit failed:', auditErr.message);
      }
      await assignLoanAccountNumber(applicationId).catch((e) => console.error('[LAN] punch disbursed:', e.message));
      await snapshotLoanBookFields(applicationId).catch((e) => console.error('[LoanBook] snapshot punch:', e.message));
      timings.core = Date.now() - phaseStart;
      phaseStart = Date.now();

      runAfterResponse('referral_reward', () => rewardPendingReferral(application.user_id));
      runAfterResponse('disbursed_email', () => sendDisbursedNotification(application, disbursalAmount));

      await logAdminActivity(
        adminId,
        'DISBURSE_LOAN',
        'tbl_loan_applications',
        applicationId,
        application.user_id,
        { status: application.application_status },
        { status: APPLICATION_STATUS.DISBURSED, bankReferenceNo: ref },
        ipAddress
      );

      await eventService.recordEvent({
        eventType: 'FUND_DISBURSED',
        targetTable: TABLES.LOAN_APPLICATIONS,
        targetId: applicationId,
        adminId,
        payload: {
          amount: disbursalAmount,
          transactionId: disbursement.transaction_id,
          bankReferenceNo: ref,
          bankId: bankDetails?.id || disbursement.disbursal_bank_id,
          disbursementId,
        },
      });

      const feeData =
        typeof application.fee_breakdown === 'string'
          ? JSON.parse(application.fee_breakdown || '{}')
          : application.fee_breakdown || {};
      const totalFees = parseFloat(feeData?._calculated?.total_fees || 0);
      const gst = parseFloat(feeData?._calculated?.gst_on_fees || 0);

      await ledgerService.postBalancedEntry({
        transactionId: `DISB-${applicationId}-${disbursementId}`,
        loanId: applicationId,
        userId: application.user_id,
        entryType: 'DISBURSEMENT',
        adminId,
        postings: [
          {
            accountName: 'Loan_Receivable',
            accountType: 'asset',
            debit: principal,
            description: 'Loan Principal Disbursed',
          },
          {
            accountName: 'Cash_At_Bank',
            accountType: 'asset',
            credit: disbursalAmount,
            description: 'Funds transferred to borrower',
          },
          {
            accountName: 'Fee_Income',
            accountType: 'revenue',
            credit: totalFees,
            description: 'Processing, KYC & Onboarding Fees',
          },
          {
            accountName: 'GST_Payable',
            accountType: 'liability',
            credit: gst,
            description: 'GST on Fees',
          },
        ],
      });

      timings.ledger = Date.now() - phaseStart;
      runAfterResponse('analytics_cache', () => clearCache('analytics_shared'));

      console.log(
        `[Punch] app ${applicationId} disb ${disbursementId} total=${Date.now() - startedAt}ms ` +
          `dupCheck=${timings.dupCheck}ms core=${timings.core}ms ledger=${timings.ledger}ms`
      );

      return {
        success: true,
        status: APPLICATION_STATUS.DISBURSED,
        disbursementId,
        bankReferenceNo: ref,
      };
    } catch (err) {
      console.error('Confirm disbursement processing error:', err);
      throw err;
    }
  },

  /**
   * @deprecated Prefer prepareDisbursement + confirmDisbursement (sheet workflow).
   * Kept for mid-migration callers; queues only — does not invent a UTR.
   */
  async finalizeDisbursement(applicationId, adminId, ipAddress = null) {
    return this.prepareDisbursement(applicationId, adminId, { ipAddress });
  },

  async initiateDisbursement(applicationId, adminId, ipAddress = null) {
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, application_status, lead_id, loan_account_number, approved_amount, principal_amount, mandate_status',
      'id = ?',
      [applicationId]
    );
    if (!application) throw new Error('Application not found');

    const adminRoleData = await db.query(
      `SELECT r.role_code, r.role_name FROM tbl_admins a 
       JOIN tbl_roles r ON a.role_id = r.id 
       WHERE a.id = ?`,
      [adminId]
    );
    const roleCode = adminRoleData?.role_code;

    const allowedRoles = ['operations', 'operations_manager', 'super_admin', 'org_admin', 'underwriter'];
    if (!allowedRoles.includes(roleCode)) {
      throw new Error('Permission Denied: Only Operations / Underwriter can queue disbursements.');
    }

    assertMandateReadyForDisbursal(application);

    return this.prepareDisbursement(applicationId, adminId, { ipAddress });
  },

  /**
   * Punch bank reference from application profile: queue if needed, then confirm.
   */
  async punchDisbursalByApplication(applicationId, adminId, options = {}) {
    const {
      bankReferenceNo,
      disbursalDate,
      remark = null,
      ipAddress = null,
      skipRoleCheck = false,
    } = options;

    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, application_status, lead_id, loan_account_number, mandate_status',
      'id = ?',
      [applicationId]
    );
    if (!application) throw new Error('Application not found');

    if (!skipRoleCheck) {
      const adminRoleData = await db.query(
        `SELECT r.role_code, r.role_name FROM tbl_admins a
         JOIN tbl_roles r ON a.role_id = r.id
         WHERE a.id = ?`,
        [adminId]
      );
      const roleCode = adminRoleData?.role_code;
      const allowedRoles = ['operations', 'operations_manager', 'super_admin', 'org_admin', 'underwriter'];
      if (!allowedRoles.includes(roleCode)) {
        throw new Error('Permission Denied: Only Operations / Underwriter can punch disbursement.');
      }
    }

    assertMandateReadyForDisbursal(application, { allowDisbursed: true });
    if (application.application_status !== APPLICATION_STATUS.DISBURSED) {
      await assertEsignCompleted(application);
      await assertPreDisbursementFraudGates(application);
    }

    if (application.application_status === APPLICATION_STATUS.DISBURSED) {
      const existing = await db.select(
        TABLES.DISBURSEMENTS,
        'id',
        'loan_application_id = ? AND status = ? ORDER BY id DESC LIMIT 1',
        [applicationId, 'success']
      );
      return {
        alreadyDisbursed: true,
        applicationId,
        disbursementId: existing?.id || null,
        message: 'Loan already disbursed',
      };
    }

    let disbursement = await db.select(
      TABLES.DISBURSEMENTS,
      'id, status, sheet_status',
      "loan_application_id = ? AND COALESCE(sheet_status, 'queued') IN ('queued','exported') ORDER BY id DESC LIMIT 1",
      [applicationId]
    );

    if (!disbursement) {
      const queued = await this.prepareDisbursement(applicationId, adminId, { ipAddress });
      if (queued?.alreadyDisbursed) return queued;
      const disbursementId = queued?.disbursementId;
      if (!disbursementId) {
        throw new Error('Failed to create disbursement row for punch');
      }
      disbursement = { id: disbursementId };
    }

    return this.confirmDisbursement(disbursement.id, adminId, {
      bankReferenceNo,
      disbursalDate,
      remark,
      ipAddress,
    });
  },

  async updateUPIId(applicationId, upiId, adminId) {
    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'user_id, application_status', 'id = ?', [applicationId]);
    if (!application) throw new Error('Application not found');

    // 🛡️ READ-ONLY WORKFLOW GUARD
    if ([APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.OFFER_REJECTED, APPLICATION_STATUS.CLOSED].includes(application.application_status)) {
      throw new Error(`Cannot update UPI for a terminal application (${application.application_status.replace(/_/g, ' ')}).`);
    }

    await db.update(TABLES.DISBURSAL_BANK_DETAILS, {
      upi_id: upiId,
      updated_at: moment().format('YYYY-MM-DD HH:mm:ss')
    }, 'user_id = ?', [application.user_id]);

    await logAdminActivity(
      adminId,
      'UPDATE_UPI_ID',
      'tbl_disbursal_bank_details',
      applicationId,
      application.user_id,
      { upi_id: 'original' },
      { upi_id: upiId }
    );

    return { success: true, message: 'UPI ID updated successfully' };
  },

  /**
   * Staff edit of disbursal IFSC / account (Overview, Loan Account, post e-sign Digitap tile).
   * Not gated by the e-sign KYC lock; terminal applications are still blocked.
   */
  async updateDisbursalBankDetails(applicationId, { ifscCode, accountNumber } = {}, adminId) {
    const { updateDisbursalBankRecord } = require('../../../../services/bank/disbursalBankUpdateService');
    const result = await updateDisbursalBankRecord(applicationId, { ifscCode, accountNumber });

    if (result.changed) {
      await logAdminActivity(
        adminId,
        'UPDATE_DISBURSAL_BANK',
        'tbl_disbursal_bank_details',
        applicationId,
        result.userId,
        result.previous,
        {
          bank_name: result.bank_name,
          ifsc_code: result.ifsc_code,
          account_number_masked: result.account_number_masked,
        }
      );
    }

    const disbursedNote = ['disbursed', 'defaulted'].includes(result.applicationStatus)
      ? ' The eNACH mandate may still reference the old account until it is re-registered.'
      : '';
    let message = 'No changes — bank details already match.';
    if (result.changed && !result.verificationReset) {
      message = `Bank name corrected to ${result.bank_name} from IFSC. Verification unchanged.`;
    } else if (result.changed) {
      message = `Bank details updated. Re-run Verify bank on Digitap KYC if a penny check is required.${disbursedNote}`;
    }
    return { ...result, message };
  },

  // Re-export for callers that historically imported cache clear from this module
  clearApplicationDetailCache,
};
