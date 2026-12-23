const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { APPLICATION_STATUS } = require('../../../../config/constants');
const moment = require('moment');
const XLSX = require('xlsx');
const eventService = require('../../../../services/audit/eventService');
const { getDbTimestamp } = require('../../../../utils/common/helpers');
const { REPEAT_CUSTOMER_EXISTS } = require('../shared/loanShared');
const { parseFeeBreakdown, extractFeeLineItems } = require('../../../../utils/loan/feeBreakdownUtils');
const { ESIGN_COMPLETE_SQL } = require('../../../../utils/loan/esignCompletion');

/** Ops-friendly labels for sheet_status / eligible (UI tabs). */
const DISBURSAL_STATUS_LABELS = {
  eligible: 'Ready for payout',
  held: 'On Hold',
  queued: 'Added to sheet',
  exported: 'Sent to bank',
  punched: 'Disbursed',
  completed: 'Disbursed',
  failed: 'Failed',
};

/** Hide from Ready/Added/Sent when the loan is no longer payable. */
const SHEET_ACTIVE_TAB_EXCLUDED_APP_STATUSES = [
  'rejected',
  'offer_rejected',
  'cancelled',
  'closed',
  'defaulted',
];

function sheetActiveAppStatusFilter(tab) {
  const t = String(tab || '').toLowerCase();
  if (t === 'queued' || t === 'exported') {
    return `la.application_status NOT IN ('${SHEET_ACTIVE_TAB_EXCLUDED_APP_STATUSES.join("','")}')`;
  }
  return null;
}

const DISBURSAL_MIS_HEADERS = [
  'S No',
  'Product Name',
  'CM ID',
  'Loan A/C',
  'Loan Type',
  'CM Name',
  'Gender',
  'Mobile No',
  'Email',
  'PAN No',
  'Applied Date',
  'City',
  'State',
  'Employer Name',
  'CIBIL Score',
  'Monthly Income',
  'Loan Sanctioned',
  'Sanction Date',
  'Disbursal Date',
  'Net Disb Amount',
  'PF Deduction',
  'GST Amount',
  'ROI',
  'PF %',
  'Repayment Amount',
  'Tenure (Days)',
  'Repayment Date',
  'Credit Manager Name',
  'Sanction Status',
  'Disbursal Status',
];

function bandRiskGrade(score) {
  const n = Number(score);
  if (!Number.isFinite(n)) return '—';
  if (n <= 25) return 'A';
  if (n <= 50) return 'B';
  if (n <= 75) return 'C';
  return 'D';
}

function mapSheetRow(row, index = 0) {
  const gstAmount =
    row.gst_on_fees != null && row.gst_on_fees !== ''
      ? Number(row.gst_on_fees || 0)
      : Number(parseFeeBreakdown(row.fee_breakdown)?._calculated?.gst_on_fees || 0);

  const sanctionAmount = Number(row.approved_amount || row.principal_amount || 0);
  const disbursalAmount = Number(row.disbursement_amount || row.amount || 0);
  const feeCalc = parseFeeBreakdown(row.fee_breakdown)?._calculated;
  const totalDeduction =
    row.total_deductions != null && row.total_deductions !== ''
      ? Number(row.total_deductions)
      : Number(feeCalc?.total_deductions ?? Math.max(0, sanctionAmount - disbursalAmount));

  const disbursalDate = row.disbursal_date
    ? moment(row.disbursal_date).format('DD-MM-YYYY')
    : (row.disbursed_at
      ? moment(row.disbursed_at).format('DD-MM-YYYY')
      : (row.exported_at ? moment(row.exported_at).format('DD-MM-YYYY') : moment().format('DD-MM-YYYY')));

  return {
    sno: index + 1,
    disbursementId: row.disbursement_id || null,
    batchId: row.batch_id || null,
    batchCode: row.batch_code || null,
    sheetStatus: row.sheet_status || null,
    leadId: row.lead_id || null,
    applicationId: row.application_id || row.id,
    applicationNumber: row.loan_account_number || row.lead_id || null,
    bankHolderName: row.account_holder_name || row.full_name || '—',
    pennyDropName: row.bank_matched_name || row.account_holder_name || row.full_name || '—',
    referenceCheck: row.reference_check || 'Pending',
    riskGrade: bandRiskGrade(row.bre_risk_score),
    caseType: Number(row.is_repeat_customer) === 1 ? 'Repeat' : 'New',
    name: row.full_name || '—',
    mobile: row.mobile || '—',
    email: row.personal_email || row.email || '—',
    status: row.application_status,
    remark: row.admin_remarks || row.disbursal_remark || '',
    callBy: row.assigned_admin_name || '—',
    date: row.application_created_at
      ? moment(row.application_created_at).format('DD-MM-YYYY')
      : '—',
    accountNo: row.account_number || '—',
    accountNoMasked: row.account_number_masked || '—',
    ifsc: row.ifsc_code || '—',
    bankName: row.bank_name || '—',
    branch: row.branch_name || '—',
    loanNo: row.loan_account_number || null,
    sanctionAmount,
    disbursalAmount,
    totalDeduction,
    gstAmount,
    customerId: row.customer_code || row.user_uuid || String(row.user_id || ''),
    bankReferenceNo: row.bank_reference_no || null,
    disbursalDate,
    punchedAt: row.punched_at || null,
    exportedAt: row.exported_at || null,
    pennyDropStatus: row.penny_drop_status || null,
    mandateStatus: row.mandate_status || null,
    payoutHold: Number(row.payout_hold) === 1,
    payoutHoldReason: row.payout_hold_reason || null,
  };
}

/** Latest video declaration must be verified (scalar subquery — no full-table aggregate). */
const LATEST_VIDEO_VERIFIED = `(
  SELECT vd.status FROM ${TABLES.VIDEO_DECLARATIONS} vd
  WHERE vd.loan_application_id = la.id
  ORDER BY vd.id DESC LIMIT 1
) = 'verified'`;

const GST_EXTRACT = `CAST(JSON_UNQUOTE(JSON_EXTRACT(la.fee_breakdown, '$._calculated.gst_on_fees')) AS DECIMAL(12,2)) AS gst_on_fees`;

/**
 * Slim joins for eligibility COUNT / filters — no admin, video aggregate, or refs aggregate.
 * Profile join only when search needs name/email.
 */
function eligibleBaseJoins(needProfile = false) {
  return `
  FROM ${TABLES.LOAN_APPLICATIONS} la
  INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
  ${needProfile ? `LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id` : ''}
  LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} bd
    ON bd.user_id = la.user_id AND bd.is_primary = 1
`;
}

const ELIGIBLE_PAGE_JOINS = `
  FROM ${TABLES.LOAN_APPLICATIONS} la
  INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
  LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
  LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} bd
    ON bd.user_id = la.user_id AND bd.is_primary = 1
  LEFT JOIN ${TABLES.ADMINS} asg ON asg.id = la.assigned_to
`;

const SELECT_ELIGIBLE = `
  SELECT
    la.id AS application_id,
    la.lead_id,
    la.loan_account_number,
    la.application_status,
    la.admin_remarks,
    la.bre_risk_score,
    ${GST_EXTRACT},
    la.processing_fee_amount,
    la.disbursement_amount,
    la.principal_amount,
    la.approved_amount,
    la.total_deductions,
    la.fee_breakdown,
    la.disbursed_at,
    la.mandate_status,
    la.payout_hold,
    la.payout_hold_reason,
    la.created_at AS application_created_at,
    la.user_id,
    u.uuid AS user_uuid,
    u.customer_code,
    u.mobile,
    u.email,
    up.full_name,
    up.personal_email,
    bd.account_holder_name,
    bd.account_number,
    bd.account_number_masked,
    bd.ifsc_code,
    bd.bank_name,
    bd.branch_name,
    bd.penny_drop_status,
    bd.bank_matched_name,
    bd.is_verified,
    bd.is_manual_verified,
    asg.full_name AS assigned_admin_name,
    ${REPEAT_CUSTOMER_EXISTS} AS is_repeat_customer
  ${ELIGIBLE_PAGE_JOINS}
`;

async function loadReferenceChecks(applicationIds) {
  const ids = [...new Set((applicationIds || []).map((id) => Number(id)).filter(Boolean))];
  if (ids.length === 0) return new Map();

  const placeholders = ids.map(() => '?').join(',');
  const rows = await db.queryAll(
    `SELECT loan_application_id,
            CASE
              WHEN SUM(CASE WHEN verification_status = 'verified' THEN 1 ELSE 0 END) > 0
                AND SUM(CASE WHEN verification_status NOT IN ('verified') THEN 1 ELSE 0 END) = 0
              THEN 'Verified'
              WHEN SUM(CASE WHEN verification_status = 'rejected' THEN 1 ELSE 0 END) > 0 THEN 'Rejected'
              WHEN COUNT(*) = 0 THEN 'N/A'
              ELSE 'Pending'
            END AS reference_check
     FROM ${TABLES.REFERENCE_DETAILS}
     WHERE loan_application_id IN (${placeholders})
     GROUP BY loan_application_id`,
    ids
  );

  const map = new Map();
  for (const row of rows || []) {
    map.set(Number(row.loan_application_id), row.reference_check || 'Pending');
  }
  return map;
}

function attachReferenceChecks(rows, refMap) {
  return (rows || []).map((row) => ({
    ...row,
    reference_check: refMap.get(Number(row.application_id || row.id)) || 'Pending',
  }));
}

function createBankExportWorkbook(mapped) {
  const sheetData = mapped.map((r) => ({
    'S.No.': r.sno,
    'Lead ID': r.leadId || '',
    'Loan No': r.loanNo || '',
    'Sanction Amount': r.sanctionAmount,
    'Disbursal Amount': r.disbursalAmount,
    'Total Deduction': r.totalDeduction,
    'Bank Holder Name': r.bankHolderName,
    'Account No': r.accountNo,
    'IFSC': r.ifsc,
    'Bank Name': r.bankName,
    'Customer ID': r.customerId,
    'Date of Disb': r.disbursalDate,
  }));

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(sheetData);
  worksheet['!cols'] = [
    { wch: 8 },
    { wch: 16 },
    { wch: 18 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
    { wch: 24 },
    { wch: 20 },
    { wch: 14 },
    { wch: 22 },
    { wch: 16 },
    { wch: 14 },
  ];
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Disbursal');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

function cleanMisField(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  const strVal = String(val).trim();
  if (strVal === '[object Object]') return '';
  return strVal;
}

function formatMisDate(val) {
  if (!val) return '';
  const m = moment(val);
  return m.isValid() ? m.format('YYYY-MM-DD') : '';
}

function csvEscapeMis(val) {
  const str = cleanMisField(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function resolvePfFromFeeBreakdown(feeBreakdown, processingFeeAmount, processingFeePercent) {
  const parsed = parseFeeBreakdown(feeBreakdown);
  const calc = parsed?._calculated || {};
  const lines = extractFeeLineItems(parsed, 0);
  const pfLine = lines.find((f) =>
    ['process_fee', 'processing_fee', 'platform_fee'].includes(String(f.fee_code || '').toLowerCase())
  );
  const pfDeduction =
    pfLine?.fee_amount != null && Number(pfLine.fee_amount) > 0
      ? Number(pfLine.fee_amount)
      : Number(
          calc.processing_fee_amount ??
            calc.process_fee ??
            processingFeeAmount ??
            0
        );
  const pfPercent =
    pfLine?.fee_percent != null && Number(pfLine.fee_percent) > 0
      ? Number(pfLine.fee_percent)
      : Number(
          calc.process_fee ??
            calc.processing_fee_percent ??
            processingFeePercent ??
            0
        );
  const gstAmount = Number(
    calc.gst_on_fees ??
      (feeBreakdown && typeof feeBreakdown === 'object'
        ? 0
        : 0)
  );
  return { pfDeduction, pfPercent, gstFromCalc: gstAmount };
}

function humanDisbursalStatus(tabOrSheetStatus) {
  const key = String(tabOrSheetStatus || '').toLowerCase();
  return DISBURSAL_STATUS_LABELS[key] || cleanMisField(tabOrSheetStatus) || '';
}

function humanSanctionStatus(applicationStatus, approvedAmount) {
  const status = String(applicationStatus || '').toLowerCase();
  if (['disbursed', 'closed', 'defaulted', 'overdue'].includes(status)) return 'Sanctioned';
  if (['approved', 'offer_sent', 'offer_accepted', 'payment_pending', 'esign_pending', 'esign_completed', 'mandate_pending'].includes(status)) {
    return 'Sanctioned';
  }
  if (['rejected', 'offer_rejected'].includes(status)) return 'Rejected';
  if (approvedAmount != null && Number(approvedAmount) > 0) return 'Sanctioned';
  return cleanMisField(applicationStatus) || '';
}

function mapMisRow(row, index, tab) {
  const feeInfo = resolvePfFromFeeBreakdown(
    row.fee_breakdown,
    row.processing_fee_amount,
    row.processing_fee_percent
  );
  const gstAmount =
    row.gst_on_fees != null && row.gst_on_fees !== ''
      ? Number(row.gst_on_fees)
      : feeInfo.gstFromCalc;

  const annualRoi =
    row.approved_interest_rate != null && row.approved_interest_rate !== ''
      ? Number(row.approved_interest_rate)
      : row.applied_interest_rate_daily != null
        ? Number((Number(row.applied_interest_rate_daily) * 365).toFixed(2))
        : '';

  const loanType =
    row.product_name ||
    (row.repayment_type === 'emi' ? 'EMI' : row.repayment_type === 'one_time' ? 'One Time' : '') ||
    '';

  const disbursalStatus =
    tab === 'eligible' || tab === 'held'
      ? humanDisbursalStatus(tab)
      : humanDisbursalStatus(row.sheet_status || tab);

  const disbursalDate =
    row.disbursal_date || row.disbursed_at || row.exported_at || null;

  return [
    index + 1,
    csvEscapeMis(row.product_name),
    cleanMisField(row.credit_assigned_to),
    cleanMisField(row.loan_account_number),
    csvEscapeMis(loanType),
    csvEscapeMis(row.credit_manager_name),
    cleanMisField(row.gender),
    cleanMisField(row.mobile),
    cleanMisField(row.personal_email || row.email),
    cleanMisField(row.pancard),
    formatMisDate(row.application_created_at || row.applied_at),
    csvEscapeMis(row.city),
    csvEscapeMis(row.state),
    csvEscapeMis(row.company_name),
    row.cibil_score ?? row.cam_cibil_score ?? '',
    row.net_monthly_income ?? '',
    row.approved_amount ?? row.principal_amount ?? '',
    formatMisDate(row.approved_at),
    formatMisDate(disbursalDate),
    row.disbursement_amount ?? row.amount ?? '',
    feeInfo.pfDeduction || '',
    gstAmount || '',
    annualRoi,
    feeInfo.pfPercent || '',
    row.total_repayment_amount ?? '',
    row.tenure_days ?? '',
    formatMisDate(row.due_date || row.repayment_due_date),
    csvEscapeMis(row.credit_manager_name),
    humanSanctionStatus(row.application_status, row.approved_amount),
    disbursalStatus,
  ].join(',');
}

class DisbursalSheetService {
  async getAdminRoleCode(adminId) {
    const row = await db.query(
      `SELECT r.role_code FROM ${TABLES.ADMINS} a
       JOIN ${TABLES.ROLES} r ON a.role_id = r.id
       WHERE a.id = ?`,
      [adminId]
    );
    return row?.role_code || null;
  }

  assertOpsRole(roleCode) {
    const allowed = ['operations', 'operations_manager', 'super_admin', 'org_admin'];
    if (!allowed.includes(roleCode)) {
      throw Object.assign(new Error('Permission denied: Operations role required'), { statusCode: 403 });
    }
  }

  /** Punch / move-to-sheet — Ops plus Underwriter / Approver. Fail stays assertOpsRole. */
  assertPunchRole(roleCode) {
    const allowed = ['operations', 'operations_manager', 'super_admin', 'org_admin', 'admin', 'underwriter', 'approver'];
    if (!allowed.includes(roleCode)) {
      throw Object.assign(new Error('Permission denied: Disbursal punch not allowed'), { statusCode: 403 });
    }
  }

  /** Sheet access for Underwriter / Approver (ops mutations stay assertOpsRole). */
  assertDisbursalViewRole(roleCode) {
    const allowed = ['operations', 'operations_manager', 'super_admin', 'org_admin', 'admin', 'underwriter', 'approver'];
    if (!allowed.includes(roleCode)) {
      throw Object.assign(new Error('Permission denied: Disbursal sheet view not allowed'), { statusCode: 403 });
    }
  }

  /** Export for bank XLSX — Ops Manager, Super Admin, and Underwriter / Approver. */
  assertExportRole(roleCode) {
    const allowed = ['operations', 'operations_manager', 'super_admin', 'org_admin', 'admin', 'underwriter', 'approver'];
    if (!allowed.includes(roleCode)) {
      throw Object.assign(
        new Error('Permission denied: Operations Manager, Super Admin, or Underwriter / Approver role required to export bank sheet'),
        { statusCode: 403 }
      );
    }
  }

  _eligibleWhere(filters = {}) {
    const heldTab = String(filters.tab || '').toLowerCase() === 'held';
    const where = [
      `la.application_status = ?`,
      `COALESCE(la.payout_hold, 0) = ${heldTab ? '1' : '0'}`,
      ESIGN_COMPLETE_SQL,
    ];
    const params = [APPLICATION_STATUS.PAYMENT_PENDING];

    if (!heldTab) {
      where.push(
        `la.mandate_status = 'registered'`,
        `(bd.is_verified = 1 OR bd.is_manual_verified = 1 OR bd.penny_drop_status = 'success')`,
        LATEST_VIDEO_VERIFIED,
        `NOT EXISTS (
           SELECT 1 FROM ${TABLES.DISBURSEMENTS} d
           WHERE d.loan_application_id = la.id
             AND (
               d.status IN ('queued', 'initiated', 'processing', 'success')
               OR d.sheet_status IN ('queued','exported','punched')
             )
         )`
      );
    }

    if (filters.mobile) {
      where.push(`u.mobile LIKE ?`);
      params.push(`%${String(filters.mobile).replace(/\D/g, '')}%`);
    }
    if (filters.search) {
      const q = `%${String(filters.search).trim()}%`;
      where.push(`(
        la.lead_id LIKE ? OR la.loan_account_number LIKE ?
        OR u.customer_code LIKE ? OR up.full_name LIKE ?
        OR u.mobile LIKE ? OR u.email LIKE ? OR up.personal_email LIKE ?
        OR CAST(la.id AS CHAR) LIKE ?
      )`);
      params.push(q, q, q, q, q, q, q, q);
    }
    if (filters.fromDate) {
      where.push(`la.created_at >= ?`);
      params.push(`${moment(filters.fromDate, ['YYYY-MM-DD', 'DD-MM-YYYY']).format('YYYY-MM-DD')} 00:00:00`);
    }
    if (filters.toDate) {
      where.push(`la.created_at < ?`);
      params.push(
        `${moment(filters.toDate, ['YYYY-MM-DD', 'DD-MM-YYYY']).add(1, 'day').format('YYYY-MM-DD')} 00:00:00`
      );
    }

    return { whereSql: where.join(' AND '), params, needProfile: Boolean(filters.search) };
  }

  /**
   * Repair loans stuck at mandate_status=failed while a registered eNACH (UMRN) still exists,
   * so they can appear on Disbursal Sheet Send without a manual DB edit.
   */
  async healMandateStatusDriftForEligible() {
    try {
      await db.query(
        `UPDATE ${TABLES.LOAN_APPLICATIONS} la
         INNER JOIN ${TABLES.MANDATE_REGISTRATIONS} m
           ON m.loan_application_id = la.id
          AND LOWER(m.status) IN ('registered', 'authorized', 'active', 'success', 'completed')
          AND (
            (m.umrn IS NOT NULL AND TRIM(m.umrn) <> '' AND LOWER(TRIM(m.umrn)) <> 'pending')
            OR m.nach_txn_id LIKE 'MANUAL-%'
            OR m.mandate_request_id LIKE 'MANUAL-%'
          )
         SET la.mandate_status = 'registered',
             la.application_status = CASE
               WHEN la.application_status IN ('mandate_pending', 'esign_completed', 'esign_pending')
               THEN ?
               ELSE la.application_status
             END,
             la.customer_status = CASE
               WHEN la.application_status IN ('mandate_pending', 'esign_completed', 'esign_pending')
               THEN ?
               ELSE la.customer_status
             END,
             la.updated_at = ?
         WHERE LOWER(COALESCE(la.mandate_status, '')) = 'failed'
           AND la.application_status IN ('payment_pending', 'mandate_pending', 'esign_completed', 'esign_pending')
           AND ${ESIGN_COMPLETE_SQL}`,
        [APPLICATION_STATUS.PAYMENT_PENDING, APPLICATION_STATUS.PAYMENT_PENDING, getDbTimestamp()]
      );
    } catch (err) {
      console.warn('[DisbursalSheet] mandate drift heal skipped:', err.message);
    }
  }

  async listEligible(filters = {}, adminId) {
    const roleCode = await this.getAdminRoleCode(adminId);
    this.assertDisbursalViewRole(roleCode);

    await this.healMandateStatusDriftForEligible();

    const page = Math.max(1, parseInt(filters.page || 1, 10));
    const limit = Math.min(100, Math.max(1, parseInt(filters.limit || 10, 10)));
    const offset = (page - 1) * limit;
    const { whereSql, params, needProfile } = this._eligibleWhere(filters);

    const countRow = await db.query(
      `SELECT COUNT(*) AS total ${eligibleBaseJoins(needProfile)} WHERE ${whereSql}`,
      params
    );
    const rows = await db.queryAll(
      `${SELECT_ELIGIBLE} WHERE ${whereSql} ORDER BY la.created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const refMap = await loadReferenceChecks((rows || []).map((r) => r.application_id));
    const enriched = attachReferenceChecks(rows, refMap);

    return {
      leads: enriched.map((r, i) => mapSheetRow(r, offset + i)),
      pagination: {
        page,
        limit,
        total: Number(countRow?.total || 0),
        totalPages: Math.ceil(Number(countRow?.total || 0) / limit) || 1,
      },
    };
  }

  async updatePayoutCase(
    applicationId,
    action,
    reason,
    adminId,
    ipAddress = null,
    accountTeamVerified = false
  ) {
    const roleCode = await this.getAdminRoleCode(adminId);
    const allowedRoles = ['super_admin', 'org_admin', 'admin', 'underwriter', 'approver'];
    if (!allowedRoles.includes(roleCode)) {
      throw Object.assign(new Error('Permission denied: payout case actions are restricted'), { statusCode: 403 });
    }

    const id = Number(applicationId);
    const normalizedAction = String(action || '').toLowerCase();
    const note = String(reason || '').trim();
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid application ID');
    if (!['hold', 'release', 'reject', 'cancel'].includes(normalizedAction)) throw new Error('Invalid payout case action');
    if (note.length < 3 || note.length > 500) throw new Error('Enter a reason between 3 and 500 characters');

    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, application_status, payout_hold',
      'id = ?',
      [id]
    );
    if (!application) throw new Error('Application not found');
    if (application.application_status !== APPLICATION_STATUS.PAYMENT_PENDING) {
      throw new Error('Only payout-ready applications can be held or cancelled');
    }

    if (normalizedAction === 'reject' || normalizedAction === 'cancel') {
      const openDisbursements = await db.queryAll(
        `SELECT id, status, sheet_status, punched_at, bank_reference_no
         FROM ${TABLES.DISBURSEMENTS}
         WHERE loan_application_id = ?
           AND (
             status IN ('queued', 'initiated', 'processing', 'success')
             OR sheet_status IN ('queued', 'exported', 'punched')
           )`,
        [id]
      );
      const hasExportedRows = (openDisbursements || []).some(
        (row) => String(row.sheet_status || '').toLowerCase() === 'exported'
      );
      if (hasExportedRows && roleCode !== 'super_admin') {
        throw new Error('Only Super Admin can cancel a case that was exported to the bank');
      }
      if (hasExportedRows && accountTeamVerified !== true) {
        throw new Error('Confirm with the account team that the exported case is not paid or processing before cancelling');
      }
      const canCancelSheetRows = (openDisbursements || []).every((row) => {
        const status = String(row.status || '').toLowerCase();
        const sheetStatus = String(row.sheet_status || 'queued').toLowerCase();
        if (status === 'queued' && sheetStatus === 'queued') return true;
        return (
          roleCode === 'super_admin' &&
          accountTeamVerified === true &&
          status === 'processing' &&
          sheetStatus === 'exported' &&
          !row.punched_at &&
          !row.bank_reference_no
        );
      });
      if (!canCancelSheetRows) {
        throw new Error(
          'This case has been punched or is not eligible for cancellation. Only Super Admin can cancel an exported, unpunched case after confirming with the account team.'
        );
      }
      const applicationQueryService = require('../applications/applicationQueryService');
      const isReject = normalizedAction === 'reject';
      const targetStatus = isReject ? APPLICATION_STATUS.REJECTED : APPLICATION_STATUS.CANCELLED;
      const statusPayload = {
        status: targetStatus,
        admin_remarks: `${isReject ? 'Payout stage rejection' : 'Payout stage cancellation'}${hasExportedRows ? ' (Super Admin confirmed with account team: not paid / not processing)' : ''}: ${note}`,
      };
      if (isReject) {
        const { buildRejectionReasonMessage } = require('../../../../config/rejectionReasons');
        statusPayload.rejectionReason = buildRejectionReasonMessage(['Other'], `Payout stage: ${note}`);
      }
      const result = await applicationQueryService.updateLoanApplicationStatus(
        id,
        statusPayload,
        adminId,
        ipAddress,
        roleCode
      );
      return { action: normalizedAction, ...result };
    }

    const now = getDbTimestamp();
    const update = normalizedAction === 'hold'
      ? {
          payout_hold: 1,
          payout_hold_reason: note,
          payout_held_by: adminId,
          payout_held_at: now,
          payout_hold_released_by: null,
          payout_hold_released_at: null,
        }
      : {
          payout_hold: 0,
          payout_hold_released_by: adminId,
          payout_hold_released_at: now,
        };
    const condition = normalizedAction === 'hold'
      ? `id = ? AND application_status = ? AND COALESCE(payout_hold, 0) = 0
         AND NOT EXISTS (
           SELECT 1 FROM ${TABLES.DISBURSEMENTS} d
           WHERE d.loan_application_id = ${TABLES.LOAN_APPLICATIONS}.id
             AND (d.status IN ('queued', 'initiated', 'processing', 'success')
               OR d.sheet_status IN ('queued', 'exported', 'punched'))
         )`
      : 'id = ? AND application_status = ? AND payout_hold = 1';
    const result = await db.update(
      TABLES.LOAN_APPLICATIONS,
      update,
      condition,
      [id, APPLICATION_STATUS.PAYMENT_PENDING]
    );
    if (!result?.affected_rows) {
      throw new Error(normalizedAction === 'hold'
        ? 'This case is already held or has moved to the disbursal sheet'
        : 'This case is not currently on hold');
    }

    await db.insert(TABLES.ADMIN_ACTIVITY_LOGS, {
      admin_id: adminId,
      action_type: normalizedAction === 'hold' ? 'DISBURSAL_PAYOUT_HOLD' : 'DISBURSAL_PAYOUT_HOLD_RELEASE',
      target_table: TABLES.LOAN_APPLICATIONS,
      target_id: id,
      target_user_id: application.user_id,
      old_data: JSON.stringify({ payout_hold: normalizedAction === 'release' }),
      new_data: JSON.stringify({
        payout_hold: normalizedAction === 'hold',
        reason: note,
      }),
      ip_address: ipAddress,
    });

    const { clearApplicationStakeholderCaches } = require('../../../../middleware/cacheMiddleware');
    await clearApplicationStakeholderCaches(id, adminId);

    return { action: normalizedAction, applicationId: id, payoutHold: normalizedAction === 'hold' };
  }

  async moveToSheet(applicationIds, adminId, ipAddress = null) {
    const roleCode = await this.getAdminRoleCode(adminId);
    this.assertPunchRole(roleCode);

    const ids = [...new Set((applicationIds || []).map((id) => parseInt(id, 10)).filter(Boolean))];
    if (ids.length === 0) throw new Error('Select at least one application');

    const adminLoanService = require('./disbursementService');
    const batchCode = `DS${moment().format('YYYYMMDDHHmmss')}${String(adminId).padStart(3, '0')}`;

    const batchResult = await db.insert(TABLES.DISBURSAL_SHEET_BATCHES, {
      batch_code: batchCode,
      status: 'draft',
      total_count: 0,
      total_amount: 0,
      created_by: adminId,
      created_at: getDbTimestamp(),
    });
    const batchId = batchResult.insertId;

    const queued = [];
    const errors = [];
    let totalAmount = 0;

    // One eligibility query for all selected IDs (avoids N full-join round-trips)
    const { whereSql, params: eligibleParams } = this._eligibleWhere({});
    const idPlaceholders = ids.map(() => '?').join(',');
    const eligibleRows = await db.queryAll(
      `${SELECT_ELIGIBLE} WHERE la.id IN (${idPlaceholders}) AND ${whereSql}`,
      [...ids, ...eligibleParams]
    );
    const eligibleById = new Map(
      (eligibleRows || []).map((r) => [Number(r.application_id || r.id), r])
    );

    const eligibleIds = ids.filter((id) => eligibleById.has(id));
    for (const applicationId of ids) {
      if (!eligibleById.has(applicationId)) {
        errors.push({ applicationId, error: 'Not eligible for disbursal sheet' });
      }
    }

    if (eligibleIds.length > 0) {
      const prepResult = await adminLoanService.prepareDisbursementBatch(eligibleIds, adminId, {
        batchId,
        ipAddress,
      });
      for (const item of prepResult.queued || []) {
        queued.push({
          applicationId: item.applicationId,
          disbursementId: item.disbursementId,
          amount: item.amount,
        });
        totalAmount += Number(item.amount || 0);
      }
      for (const item of prepResult.errors || []) {
        errors.push(item);
      }
    }

    if (queued.length === 0) {
      await db.update(
        TABLES.DISBURSAL_SHEET_BATCHES,
        { status: 'cancelled', total_count: 0, total_amount: 0 },
        'id = ?',
        [batchId]
      );
      throw new Error(errors[0]?.error || 'No applications could be moved to the sheet');
    }

    await db.update(
      TABLES.DISBURSAL_SHEET_BATCHES,
      {
        total_count: queued.length,
        total_amount: totalAmount,
        status: 'draft',
      },
      'id = ?',
      [batchId]
    );

    await eventService.recordEvent({
      eventType: 'DISBURSAL_SHEET_CREATED',
      targetTable: TABLES.DISBURSAL_SHEET_BATCHES,
      targetId: batchId,
      adminId,
      payload: { batchCode, queuedCount: queued.length, totalAmount, errors },
    });

    return { batchId, batchCode, queued, errors, totalAmount };
  }

  async listSheet(filters = {}, adminId) {
    const roleCode = await this.getAdminRoleCode(adminId);
    this.assertDisbursalViewRole(roleCode);

    const tab = String(filters.tab || 'queued').toLowerCase();
    const page = Math.max(1, parseInt(filters.page || 1, 10));
    const limit = Math.min(100, Math.max(1, parseInt(filters.limit || 10, 10)));
    const offset = (page - 1) * limit;

    let sheetStatusFilter = `COALESCE(d.sheet_status, 'queued') = 'queued'`;
    if (tab === 'exported') sheetStatusFilter = `d.sheet_status = 'exported'`;
    if (tab === 'completed' || tab === 'punched') sheetStatusFilter = `d.sheet_status = 'punched'`;
    if (tab === 'failed') sheetStatusFilter = `d.sheet_status = 'failed'`;

    const where = [sheetStatusFilter];
    const activeAppFilter = sheetActiveAppStatusFilter(tab);
    if (activeAppFilter) where.push(activeAppFilter);
    const params = [];
    const needProfile = Boolean(filters.search);

    if (filters.mobile) {
      where.push(`u.mobile LIKE ?`);
      params.push(`%${String(filters.mobile).replace(/\D/g, '')}%`);
    }
    if (filters.search) {
      const q = `%${String(filters.search).trim()}%`;
      where.push(`(
        la.lead_id LIKE ? OR la.loan_account_number LIKE ?
        OR u.customer_code LIKE ? OR up.full_name LIKE ?
        OR u.mobile LIKE ? OR d.bank_reference_no LIKE ?
        OR CAST(la.id AS CHAR) LIKE ?
      )`);
      params.push(q, q, q, q, q, q, q);
    }

    const dateCol = tab === 'exported' ? 'd.exported_at' : 'd.created_at';
    if (filters.fromDate) {
      const fromTs = `${moment(filters.fromDate, ['YYYY-MM-DD', 'DD-MM-YYYY']).format('YYYY-MM-DD')} 00:00:00`;
      where.push(`${dateCol} >= ?`);
      params.push(fromTs);
    }
    if (filters.toDate) {
      const toExclusive = `${moment(filters.toDate, ['YYYY-MM-DD', 'DD-MM-YYYY']).add(1, 'day').format('YYYY-MM-DD')} 00:00:00`;
      where.push(`${dateCol} < ?`);
      params.push(toExclusive);
    }

    const whereSql = where.join(' AND ');

    const countFromSql = `
      FROM ${TABLES.DISBURSEMENTS} d
      INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = d.loan_application_id
      INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
      ${needProfile ? `LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id` : ''}
    `;

    const pageFromSql = `
      FROM ${TABLES.DISBURSEMENTS} d
      INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = d.loan_application_id
      INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
      LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
      LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} bd ON bd.id = d.disbursal_bank_id
      LEFT JOIN ${TABLES.ADMINS} asg ON asg.id = la.assigned_to
      LEFT JOIN ${TABLES.DISBURSAL_SHEET_BATCHES} b ON b.id = d.batch_id
    `;

    const countRow = await db.query(`SELECT COUNT(*) AS total ${countFromSql} WHERE ${whereSql}`, params);
    const rows = await db.queryAll(
      `SELECT
        d.id AS disbursement_id,
        d.batch_id,
        d.amount,
        COALESCE(d.sheet_status, 'queued') AS sheet_status,
        d.bank_reference_no,
        d.disbursal_date,
        d.disbursal_remark,
        d.exported_at,
        d.punched_at,
        d.status AS disbursement_status,
        b.batch_code,
        la.id AS application_id,
        la.lead_id,
        la.loan_account_number,
        la.application_status,
        la.admin_remarks,
        la.bre_risk_score,
        ${GST_EXTRACT},
        la.processing_fee_amount,
        la.disbursement_amount,
        la.principal_amount,
        la.approved_amount,
        la.total_deductions,
        la.fee_breakdown,
        la.disbursed_at,
        la.mandate_status,
        la.payout_hold_reason,
        la.created_at AS application_created_at,
        la.user_id,
        u.uuid AS user_uuid,
        u.customer_code,
        u.mobile,
        u.email,
        up.full_name,
        up.personal_email,
        bd.account_holder_name,
        bd.account_number,
        bd.account_number_masked,
        bd.ifsc_code,
        bd.bank_name,
        bd.branch_name,
        bd.penny_drop_status,
        bd.bank_matched_name,
        asg.full_name AS assigned_admin_name,
        ${REPEAT_CUSTOMER_EXISTS} AS is_repeat_customer
      ${pageFromSql}
      WHERE ${whereSql}
      ORDER BY d.id DESC
      LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const refMap = await loadReferenceChecks((rows || []).map((r) => r.application_id));
    const enriched = attachReferenceChecks(rows, refMap);

    const leads = enriched.map((r, i) => {
      const mapped = mapSheetRow(r, offset + i);
      if (roleCode === 'operations') {
        mapped.accountNo = mapped.accountNoMasked || '****';
      }
      return mapped;
    });

    return {
      tab,
      leads,
      pagination: {
        page,
        limit,
        total: Number(countRow?.total || 0),
        totalPages: Math.ceil(Number(countRow?.total || 0) / limit) || 1,
      },
    };
  }

  async exportBatch(batchId, adminId, ipAddress = null) {
    const roleCode = await this.getAdminRoleCode(adminId);
    this.assertExportRole(roleCode);

    const batch = await db.select(TABLES.DISBURSAL_SHEET_BATCHES, '*', 'id = ?', [batchId]);
    if (!batch) throw new Error('Batch not found');

    const rows = await db.queryAll(
      `SELECT
        d.id AS disbursement_id,
        d.batch_id,
        d.amount,
        d.sheet_status,
        d.disbursal_date,
        d.exported_at,
        la.id AS application_id,
        la.lead_id,
        la.loan_account_number,
        la.application_status,
        la.admin_remarks,
        la.bre_risk_score,
        ${GST_EXTRACT},
        la.processing_fee_amount,
        la.disbursement_amount,
        la.principal_amount,
        la.approved_amount,
        la.total_deductions,
        la.fee_breakdown,
        la.disbursed_at,
        la.mandate_status,
        la.created_at AS application_created_at,
        la.user_id,
        u.uuid AS user_uuid,
        u.customer_code,
        u.mobile,
        u.email,
        up.full_name,
        up.personal_email,
        bd.account_holder_name,
        bd.account_number,
        bd.account_number_masked,
        bd.ifsc_code,
        bd.bank_name,
        bd.branch_name,
        bd.penny_drop_status,
        bd.bank_matched_name,
        asg.full_name AS assigned_admin_name,
        ${REPEAT_CUSTOMER_EXISTS} AS is_repeat_customer,
        b.batch_code
      FROM ${TABLES.DISBURSEMENTS} d
      INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = d.loan_application_id
      INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
      LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
      LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} bd ON bd.id = d.disbursal_bank_id
      LEFT JOIN ${TABLES.ADMINS} asg ON asg.id = la.assigned_to
      LEFT JOIN ${TABLES.DISBURSAL_SHEET_BATCHES} b ON b.id = d.batch_id
      WHERE d.batch_id = ? AND COALESCE(d.sheet_status, 'queued') IN ('queued', 'exported')
        AND ${ESIGN_COMPLETE_SQL}
      ORDER BY d.id ASC`,
      [batchId]
    );

    if (!rows || rows.length === 0) throw new Error('No disbursements in this batch to export');

    const refMap = await loadReferenceChecks(rows.map((r) => r.application_id));
    const enriched = attachReferenceChecks(rows, refMap);
    const mapped = enriched.map((r, i) => mapSheetRow(r, i));
    const buffer = createBankExportWorkbook(mapped);
    const fileName = `disbursal_${batch.batch_code}_${moment().format('YYYYMMDD_HHmmss')}.xlsx`;
    const exportedAt = getDbTimestamp();

    await db.query(
      `UPDATE ${TABLES.DISBURSEMENTS}
       SET sheet_status = 'exported', status = 'processing',
           exported_by = ?, exported_at = ?
       WHERE batch_id = ? AND COALESCE(sheet_status, 'queued') = 'queued'
         AND EXISTS (
           SELECT 1 FROM ${TABLES.LOAN_APPLICATIONS} la
           WHERE la.id = ${TABLES.DISBURSEMENTS}.loan_application_id
             AND ${ESIGN_COMPLETE_SQL}
         )`,
      [adminId, exportedAt, batchId]
    );

    await db.query(
      `UPDATE ${TABLES.DISBURSAL_SHEET_BATCHES}
       SET status = CASE WHEN NOT EXISTS (
             SELECT 1 FROM ${TABLES.DISBURSEMENTS} remaining
             WHERE remaining.batch_id = ${TABLES.DISBURSAL_SHEET_BATCHES}.id
               AND COALESCE(remaining.sheet_status, 'queued') = 'queued'
           ) THEN 'exported' ELSE 'draft' END,
           exported_by = ?, exported_at = ?, export_file_name = ?
       WHERE id = ?`,
      [adminId, exportedAt, fileName, batchId]
    );

    await db.insert(TABLES.ADMIN_ACTIVITY_LOGS, {
      admin_id: adminId,
      action_type: 'DISBURSAL_SHEET_EXPORT',
      target_table: TABLES.DISBURSAL_SHEET_BATCHES,
      target_id: batchId,
      target_user_id: null,
      old_data: JSON.stringify({ status: batch.status }),
      new_data: JSON.stringify({ status: 'exported', fileName, rowCount: mapped.length }),
      ip_address: ipAddress,
    });

    await eventService.recordEvent({
      eventType: 'DISBURSAL_SHEET_EXPORTED',
      targetTable: TABLES.DISBURSAL_SHEET_BATCHES,
      targetId: batchId,
      adminId,
      payload: { fileName, rowCount: mapped.length, unmaskedAccounts: true },
    });

    return { buffer, fileName, rowCount: mapped.length, batchCode: batch.batch_code };
  }

  async exportLatestDraftOrBatch(batchId, adminId, ipAddress = null) {
    if (batchId && batchId !== 'latest') {
      return this.exportBatch(parseInt(batchId, 10), adminId, ipAddress);
    }
    const latest = await db.select(
      TABLES.DISBURSAL_SHEET_BATCHES,
      'id',
      "status IN ('draft','exported') ORDER BY id DESC LIMIT 1"
    );
    if (!latest) throw new Error('No disbursal batch available to export');
    return this.exportBatch(latest.id, adminId, ipAddress);
  }

  async exportSelected(disbursementIds, adminId, ipAddress = null) {
    const roleCode = await this.getAdminRoleCode(adminId);
    this.assertExportRole(roleCode);

    if (!Array.isArray(disbursementIds) || disbursementIds.length === 0 || disbursementIds.length > 2000) {
      throw new Error('Select between 1 and 2000 disbursements to export');
    }

    const ids = [...new Set(disbursementIds.map(Number))];
    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new Error('Selected disbursement IDs are invalid');
    }

    const placeholders = ids.map(() => '?').join(',');
    const rows = await db.queryAll(
      `SELECT
        d.id AS disbursement_id,
        d.batch_id,
        d.amount,
        d.sheet_status,
        d.disbursal_date,
        d.exported_at,
        la.id AS application_id,
        la.lead_id,
        la.loan_account_number,
        la.application_status,
        la.admin_remarks,
        la.bre_risk_score,
        ${GST_EXTRACT},
        la.processing_fee_amount,
        la.disbursement_amount,
        la.principal_amount,
        la.approved_amount,
        la.total_deductions,
        la.fee_breakdown,
        la.disbursed_at,
        la.mandate_status,
        la.created_at AS application_created_at,
        la.user_id,
        u.uuid AS user_uuid,
        u.customer_code,
        u.mobile,
        u.email,
        up.full_name,
        up.personal_email,
        bd.account_holder_name,
        bd.account_number,
        bd.account_number_masked,
        bd.ifsc_code,
        bd.bank_name,
        bd.branch_name,
        bd.penny_drop_status,
        bd.bank_matched_name,
        asg.full_name AS assigned_admin_name,
        ${REPEAT_CUSTOMER_EXISTS} AS is_repeat_customer,
        b.batch_code,
        b.status AS batch_status
      FROM ${TABLES.DISBURSEMENTS} d
      INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = d.loan_application_id
      INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
      LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
      LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} bd ON bd.id = d.disbursal_bank_id
      LEFT JOIN ${TABLES.ADMINS} asg ON asg.id = la.assigned_to
      LEFT JOIN ${TABLES.DISBURSAL_SHEET_BATCHES} b ON b.id = d.batch_id
      WHERE d.id IN (${placeholders})
        AND COALESCE(d.sheet_status, 'queued') IN ('queued', 'exported')
        AND ${ESIGN_COMPLETE_SQL}
      ORDER BY d.id ASC`,
      ids
    );

    if (rows.length !== ids.length) {
      throw new Error('One or more selected disbursements are no longer available to export');
    }

    const refMap = await loadReferenceChecks(rows.map((row) => row.application_id));
    const mapped = attachReferenceChecks(rows, refMap).map((row, index) => mapSheetRow(row, index));
    const exportedAt = getDbTimestamp();
    const fileName = `disbursal_selected_${moment().format('YYYYMMDD_HHmmss')}.xlsx`;
    const buffer = createBankExportWorkbook(mapped);

    await db.query(
      `UPDATE ${TABLES.DISBURSEMENTS}
       SET sheet_status = 'exported', status = 'processing',
           exported_by = ?, exported_at = ?
       WHERE id IN (${placeholders}) AND COALESCE(sheet_status, 'queued') = 'queued'
         AND EXISTS (
           SELECT 1 FROM ${TABLES.LOAN_APPLICATIONS} la
           WHERE la.id = ${TABLES.DISBURSEMENTS}.loan_application_id
             AND ${ESIGN_COMPLETE_SQL}
         )`,
      [adminId, exportedAt, ...ids]
    );

    const batches = new Map();
    rows.forEach((row) => {
      if (row.batch_id && !batches.has(Number(row.batch_id))) {
        batches.set(Number(row.batch_id), {
          id: Number(row.batch_id),
          code: row.batch_code,
          status: row.batch_status,
          rowCount: 0,
        });
      }
      if (row.batch_id) batches.get(Number(row.batch_id)).rowCount += 1;
    });

    const batchIds = [...batches.keys()];
    if (batchIds.length > 0) {
      const batchPlaceholders = batchIds.map(() => '?').join(',');
      await db.query(
        `UPDATE ${TABLES.DISBURSAL_SHEET_BATCHES}
         SET status = CASE WHEN NOT EXISTS (
               SELECT 1 FROM ${TABLES.DISBURSEMENTS} remaining
               WHERE remaining.batch_id = ${TABLES.DISBURSAL_SHEET_BATCHES}.id
                 AND COALESCE(remaining.sheet_status, 'queued') = 'queued'
             ) THEN 'exported' ELSE status END,
             exported_by = ?, exported_at = ?, export_file_name = ?
         WHERE id IN (${batchPlaceholders})
        `,
        [adminId, exportedAt, fileName, ...batchIds]
      );

      await Promise.all(batchIds.map(async (batchId) => {
        const batch = batches.get(batchId);
        await db.insert(TABLES.ADMIN_ACTIVITY_LOGS, {
          admin_id: adminId,
          action_type: 'DISBURSAL_SHEET_EXPORT',
          target_table: TABLES.DISBURSAL_SHEET_BATCHES,
          target_id: batchId,
          target_user_id: null,
          old_data: JSON.stringify({ status: batch.status }),
          new_data: JSON.stringify({ status: 'exported', fileName, rowCount: batch.rowCount }),
          ip_address: ipAddress,
        });
        await eventService.recordEvent({
          eventType: 'DISBURSAL_SHEET_EXPORTED',
          targetTable: TABLES.DISBURSAL_SHEET_BATCHES,
          targetId: batchId,
          adminId,
          payload: { fileName, rowCount: batch.rowCount, unmaskedAccounts: true },
        });
      }));
    }

    return { buffer, fileName, rowCount: mapped.length };
  }

  async punch(disbursementId, adminId, payload, ipAddress = null) {
    const roleCode = await this.getAdminRoleCode(adminId);
    this.assertPunchRole(roleCode);

    const adminLoanService = require('./disbursementService');
    return adminLoanService.confirmDisbursement(disbursementId, adminId, {
      bankReferenceNo: payload.bankReferenceNo || payload.disbursalReferenceNo,
      disbursalDate: payload.disbursalDate,
      remark: payload.remark,
      ipAddress,
    });
  }

  async fail(disbursementId, adminId, reason = null, ipAddress = null) {
    const roleCode = await this.getAdminRoleCode(adminId);
    this.assertOpsRole(roleCode);

    const disbursement = await db.select(TABLES.DISBURSEMENTS, '*', 'id = ?', [disbursementId]);
    if (!disbursement) throw new Error('Disbursement not found');
    if (disbursement.sheet_status === 'punched' || disbursement.status === 'success') {
      throw new Error('Cannot fail a punched / successful disbursement');
    }

    await db.update(
      TABLES.DISBURSEMENTS,
      {
        status: 'failed',
        sheet_status: 'failed',
        failure_reason: reason || 'Bank rejected',
        failure_code: 'BANK_REJECT',
        disbursal_remark: reason || disbursement.disbursal_remark,
      },
      'id = ?',
      [disbursementId]
    );

    await db.update(
      TABLES.LOAN_APPLICATIONS,
      {
        application_status: APPLICATION_STATUS.PAYMENT_PENDING,
        customer_status: APPLICATION_STATUS.PAYMENT_PENDING,
        updated_at: getDbTimestamp(),
      },
      'id = ?',
      [disbursement.loan_application_id]
    );

    await db.insert(TABLES.ADMIN_ACTIVITY_LOGS, {
      admin_id: adminId,
      action_type: 'DISBURSAL_SHEET_FAIL',
      target_table: TABLES.DISBURSEMENTS,
      target_id: disbursementId,
      target_user_id: disbursement.user_id,
      old_data: JSON.stringify({ sheet_status: disbursement.sheet_status }),
      new_data: JSON.stringify({ sheet_status: 'failed', reason }),
      ip_address: ipAddress,
    });

    return { success: true, disbursementId, applicationId: disbursement.loan_application_id };
  }

  /**
   * When an application is rejected/cancelled, remove open sheet rows from Ready/Added/Sent.
   * Does not touch punched/success disbursements.
   */
  async failOpenSheetRowsForApplication(applicationId, reason = null) {
    const appId = Number(applicationId);
    if (!Number.isFinite(appId) || appId <= 0) return { affected: 0 };

    const result = await db.queryAll(
      `UPDATE ${TABLES.DISBURSEMENTS}
       SET sheet_status = 'failed',
           status = 'failed',
           failure_reason = ?,
           failure_code = 'APP_REJECTED'
       WHERE loan_application_id = ?
         AND COALESCE(sheet_status, 'queued') IN ('queued', 'exported')
         AND COALESCE(status, '') NOT IN ('success')`,
      [
        reason || 'Application rejected — removed from disbursal sheet',
        appId,
      ]
    );

    const affected = Number(result?.affectedRows ?? result?.changedRows ?? 0);
    return { affected };
  }

  async listBatches(adminId) {
    const roleCode = await this.getAdminRoleCode(adminId);
    this.assertDisbursalViewRole(roleCode);
    const rows = await db.queryAll(
      `SELECT b.*, a.full_name AS created_by_name
       FROM ${TABLES.DISBURSAL_SHEET_BATCHES} b
       LEFT JOIN ${TABLES.ADMINS} a ON a.id = b.created_by
       ORDER BY b.id DESC LIMIT 50`
    );
    return rows || [];
  }

  /**
   * Ops MIS CSV for the current Disbursal sheet tab + filters (not the bank payout XLSX).
   */
  async exportMis(filters = {}, adminId) {
    const roleCode = await this.getAdminRoleCode(adminId);
    this.assertDisbursalViewRole(roleCode);

    const tab = String(filters.tab || 'eligible').toLowerCase();
    const misSelectExtras = `
      la.processing_fee_percent,
      la.approved_interest_rate,
      la.applied_interest_rate_daily,
      la.tenure_days,
      la.total_repayment_amount,
      la.due_date,
      la.approved_at,
      la.credit_assigned_to,
      la.product_id,
      ${require('../../../../config/loanTermsDefaults').sqlString(require('../../../../config/loanTermsDefaults').getLoanTerms().scheme_name)} AS product_name,
      ${require('../../../../config/loanTermsDefaults').sqlString(require('../../../../config/loanTermsDefaults').getLoanTerms().repayment_type)} AS repayment_type,
      up.gender,
      up.pancard,
      up.city,
      up.state,
      up.company_name,
      up.net_monthly_income,
      cm.full_name AS credit_manager_name,
      (
        SELECT c.cibil_score
        FROM ${TABLES.CIBIL_REPORTS} c
        WHERE c.user_id = la.user_id
        ORDER BY c.id DESC
        LIMIT 1
      ) AS cibil_score,
      CAST(JSON_UNQUOTE(JSON_EXTRACT(cam.particulars_json, '$.cibil_score')) AS DECIMAL(10,2)) AS cam_cibil_score
    `;

    let rows = [];

    if (tab === 'eligible' || tab === 'held') {
      const { whereSql, params } = this._eligibleWhere({ ...filters, search: filters.search || '' });
      // Profile always needed for MIS demographics
      rows = await db.queryAll(
        `SELECT
          la.id AS application_id,
          la.lead_id,
          la.loan_account_number,
          la.application_status,
          ${GST_EXTRACT},
          la.processing_fee_amount,
          la.disbursement_amount,
          la.principal_amount,
          la.approved_amount,
          la.total_deductions,
          la.fee_breakdown,
          la.disbursed_at,
          la.mandate_status,
          la.created_at AS application_created_at,
          la.user_id,
          u.mobile,
          u.email,
          up.full_name,
          up.personal_email,
          ${misSelectExtras}
        FROM ${TABLES.LOAN_APPLICATIONS} la
        INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
        LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
        LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} bd
          ON bd.user_id = la.user_id AND bd.is_primary = 1
        LEFT JOIN ${TABLES.ADMINS} cm ON cm.id = la.credit_assigned_to
        LEFT JOIN ${TABLES.APPLICATION_CAM} cam ON cam.application_id = la.id
        WHERE ${whereSql}
        ORDER BY la.created_at DESC
        LIMIT 5000`,
        params
      );
    } else {
      let sheetStatusFilter = `d.sheet_status = 'queued'`;
      if (tab === 'exported') sheetStatusFilter = `d.sheet_status = 'exported'`;
      if (tab === 'completed' || tab === 'punched') sheetStatusFilter = `d.sheet_status = 'punched'`;
      if (tab === 'failed') sheetStatusFilter = `d.sheet_status = 'failed'`;

      const where = [sheetStatusFilter];
      const activeAppFilter = sheetActiveAppStatusFilter(tab);
      if (activeAppFilter) where.push(activeAppFilter);
      const params = [];

      if (filters.mobile) {
        where.push(`u.mobile LIKE ?`);
        params.push(`%${String(filters.mobile).replace(/\D/g, '')}%`);
      }
      if (filters.search) {
        const q = `%${String(filters.search).trim()}%`;
        where.push(`(
          la.lead_id LIKE ? OR la.loan_account_number LIKE ?
          OR u.customer_code LIKE ? OR up.full_name LIKE ?
          OR u.mobile LIKE ? OR d.bank_reference_no LIKE ?
          OR CAST(la.id AS CHAR) LIKE ?
        )`);
        params.push(q, q, q, q, q, q, q);
      }

      const dateCol = tab === 'exported' ? 'd.exported_at' : tab === 'completed' || tab === 'punched' ? 'd.punched_at' : 'd.created_at';
      if (filters.fromDate) {
        const fromTs = `${moment(filters.fromDate, ['YYYY-MM-DD', 'DD-MM-YYYY']).format('YYYY-MM-DD')} 00:00:00`;
        where.push(`${dateCol} >= ?`);
        params.push(fromTs);
      }
      if (filters.toDate) {
        const toExclusive = `${moment(filters.toDate, ['YYYY-MM-DD', 'DD-MM-YYYY']).add(1, 'day').format('YYYY-MM-DD')} 00:00:00`;
        where.push(`${dateCol} < ?`);
        params.push(toExclusive);
      }

      rows = await db.queryAll(
        `SELECT
          d.id AS disbursement_id,
          d.amount,
          d.sheet_status,
          d.disbursal_date,
          d.exported_at,
          d.punched_at,
          la.id AS application_id,
          la.lead_id,
          la.loan_account_number,
          la.application_status,
          ${GST_EXTRACT},
          la.processing_fee_amount,
          la.disbursement_amount,
          la.principal_amount,
          la.approved_amount,
          la.total_deductions,
          la.fee_breakdown,
          la.disbursed_at,
          la.mandate_status,
          la.created_at AS application_created_at,
          la.user_id,
          u.mobile,
          u.email,
          up.full_name,
          up.personal_email,
          ${misSelectExtras}
        FROM ${TABLES.DISBURSEMENTS} d
        INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = d.loan_application_id
        INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
        LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
        LEFT JOIN ${TABLES.ADMINS} cm ON cm.id = la.credit_assigned_to
        LEFT JOIN ${TABLES.APPLICATION_CAM} cam ON cam.application_id = la.id
        WHERE ${where.join(' AND ')}
        ORDER BY d.id DESC
        LIMIT 5000`,
        params
      );
    }

    let csv = `${DISBURSAL_MIS_HEADERS.join(',')}\n`;
    (rows || []).forEach((row, i) => {
      csv += `${mapMisRow(row, i, tab)}\n`;
    });

    const tabLabel = String(DISBURSAL_STATUS_LABELS[tab] || tab)
      .replace(/\s+/g, '_');
    const filename = `Disbursal_MIS_${tabLabel}_${moment().format('YYYY-MM-DD')}.csv`;
    return { csv, filename, rowCount: (rows || []).length };
  }
}

module.exports = new DisbursalSheetService();
