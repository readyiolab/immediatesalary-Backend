const { db, TABLES } = require('../shared/shared');

const PRE_SANCTION_STATUSES = [
  'draft', 'submitted', 'pending_review', 'under_verification', 'under_review',
  'pending_eligibility', 'pending_pd', 'recommended', 'returned_to_credit_manager',
  'offer_sent', 'offer_accepted', 'video_declaration_pending',
  'video_declaration_submitted', 'video_declaration_rejected',
  'esign_pending', 'pending_esign', 'esign_completed', 'mandate_pending',
  'payment_pending', 'rejected', 'offer_rejected',
];

const POST_DISBURSEMENT_STATUSES = [
  'disbursed', 'closed', 'defaulted', 'overdue',
];

const MIS_HEADERS = [
  'Application ID',
  'Lead ID',
  'Loan Account ID',
  'Customer ID',
  'Status',
  'Applied Date',
  'Submitted Date',
  'Applicant Name',
  'Mobile',
  'Email',
  'DOB',
  'Gender',
  'PAN',
  'Aadhaar',
  'Address',
  'City',
  'State',
  'Pincode',
  'Company',
  'Salary',
  'Repeat Customer',
  'Requested Amount',
  'Approved Amount',
  'Tenure (Days)',
  'Daily Interest Rate (%)',
  'Annual ROI (%)',
  'Interest Amount',
  'Processing Fee / Deductions',
  'Net Disbursed Amount',
  'Total Repayment',
  'Approved Date',
  'Offer Sent Date',
  'Offer Accepted Date',
  'Disbursed Date',
  'Repayment Due Date',
  'Paid Date',
  'Closed Date',
  'Rejected Date',
  'Repayment Status',
  'EMI Amount',
  'Penalty',
  'Outstanding Amount',
  'DPD (Days)',
  'Rejection Reason',
  'BRE Decision',
  'BRE Score',
  'Telecaller',
  'Credit Manager',
  'Underwriter',
  'Operations',
  'Mandate Status',
  'E-sign Status',
  'Bank Name',
  'IFSC',
  'Account Number',
  'Disbursal UTR',
];

function cleanField(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val);
    } catch (e) {
      return String(val);
    }
  }
  const strVal = String(val).trim();
  if (strVal === '[object Object]') return '';
  return strVal;
}

function formatDate(val) {
  if (!val) return '';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().split('T')[0];
}

function csvEscape(val) {
  const str = cleanField(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function resolveAddress(row) {
  let addressVal = cleanField(row.Address);
  if (!addressVal || addressVal === '[object Object]') {
    if (row.AadhaarAddress) {
      try {
        const parsed = typeof row.AadhaarAddress === 'string'
          ? JSON.parse(row.AadhaarAddress)
          : row.AadhaarAddress;
        if (parsed && typeof parsed === 'object') {
          addressVal = parsed.address || parsed.fullAddress || [
            parsed.house, parsed.street, parsed.loc, parsed.vtc,
            parsed.district, parsed.state, parsed.pincode,
          ].filter(Boolean).join(', ');
        } else {
          addressVal = String(row.AadhaarAddress);
        }
      } catch (e) {
        addressVal = String(row.AadhaarAddress);
      }
    }
  }
  return cleanField(addressVal);
}

function buildStatusFilter(category) {
  if (category === 'pre_sanction') {
    return {
      clause: `WHERE app.application_status IN (${PRE_SANCTION_STATUSES.map(() => '?').join(',')})`,
      params: [...PRE_SANCTION_STATUSES],
    };
  }
  if (category === 'post_disbursement') {
    return {
      clause: `WHERE app.application_status IN (${POST_DISBURSEMENT_STATUSES.map(() => '?').join(',')})`,
      params: [...POST_DISBURSEMENT_STATUSES],
    };
  }
  return { clause: '', params: [] };
}

async function fetchMisRows(category = 'all') {
  const { clause, params } = buildStatusFilter(category);

  const query = `
    SELECT
      app.id AS ApplicationID,
      app.lead_id AS LeadID,
      app.loan_account_number AS LoanAccountID,
      u.customer_code AS CustomerID,
      app.application_status AS Status,
      app.created_at AS AppliedDate,
      app.submitted_at AS SubmittedDate,
      up.full_name AS ApplicantName,
      COALESCE(u.mobile, up.mobile) AS Mobile,
      COALESCE(up.personal_email, u.email) AS Email,
      up.dob AS DOB,
      up.gender AS Gender,
      up.pancard AS PanCard,
      kyc.aadhaar_number_masked AS Aadhaar,
      up.current_address AS Address,
      kyc.aadhaar_address AS AadhaarAddress,
      up.city AS City,
      up.state AS State,
      up.pincode AS Pincode,
      up.company_name AS CompanyName,
      up.net_monthly_income AS Salary,
      CASE WHEN EXISTS (
        SELECT 1 FROM ${TABLES.LOAN_APPLICATIONS} prior
        WHERE prior.user_id = app.user_id
          AND prior.application_status IN ('disbursed', 'closed')
          AND prior.created_at < app.created_at
      ) THEN 'Y' ELSE 'N' END AS RepeatCustomer,
      app.requested_amount AS RequestedAmount,
      app.principal_amount AS PrincipalAmount,
      app.approved_amount AS ApprovedAmount,
      app.tenure_days AS TenureDays,
      app.applied_interest_rate_daily AS DailyInterestRate,
      app.approved_interest_rate AS AnnualROI,
      app.interest_amount AS InterestAmount,
      app.total_deductions AS TotalDeductions,
      app.processing_fee_amount AS ProcessingFeeAmount,
      app.disbursement_amount AS NetDisbursedAmount,
      app.total_repayment_amount AS TotalRepayment,
      app.approved_at AS ApprovedDate,
      app.offer_sent_at AS OfferSentDate,
      app.offer_accepted_at AS OfferAcceptedDate,
      app.disbursed_at AS DisbursedDate,
      COALESCE(rep.repayment_due_date, app.due_date) AS RepaymentDueDate,
      rep.paid_date AS PaidDate,
      app.closed_at AS ClosedDate,
      app.rejected_at AS RejectedDate,
      rep.repayment_status AS RepaymentStatus,
      rep.emi_amount AS EmiAmount,
      rep.penalty_amount AS PenaltyAmount,
      rep.outstanding_amount AS OutstandingAmount,
      rep.max_dpd AS MaxDpd,
      app.rejection_reason AS RejectionReason,
      app.bre_decision AS BreDecision,
      app.bre_approval_score AS BreScore,
      tele.full_name AS TelecallerName,
      cm.full_name AS CreditManagerName,
      uw.full_name AS UnderwriterName,
      ops.full_name AS OperationsName,
      app.mandate_status AS MandateStatus,
      app.esign_status AS EsignStatus,
      bank.bank_name AS BankName,
      bank.ifsc_code AS IfscCode,
      bank.account_number_masked AS AccountMasked,
      COALESCE(disb.bank_reference_no, disb.utr_number) AS DisbursalUtr
    FROM ${TABLES.LOAN_APPLICATIONS} app
    LEFT JOIN ${TABLES.USERS} u ON app.user_id = u.id
    LEFT JOIN ${TABLES.USER_PROFILES} up ON app.user_id = up.user_id
    LEFT JOIN ${TABLES.EKYC_VERIFICATIONS} kyc ON app.user_id = kyc.user_id
    LEFT JOIN ${TABLES.ADMINS} tele ON app.assigned_to = tele.id
    LEFT JOIN ${TABLES.ADMINS} cm ON app.credit_assigned_to = cm.id
    LEFT JOIN ${TABLES.ADMINS} uw ON app.underwriter_assigned_to = uw.id
    LEFT JOIN ${TABLES.ADMINS} ops ON app.ops_assigned_to = ops.id
    LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} bank ON bank.user_id = app.user_id AND bank.is_primary = 1
    LEFT JOIN (
      SELECT
        loan_application_id,
        MAX(id) AS latest_disb_id
      FROM ${TABLES.DISBURSEMENTS}
      GROUP BY loan_application_id
    ) disb_pick ON disb_pick.loan_application_id = app.id
    LEFT JOIN ${TABLES.DISBURSEMENTS} disb ON disb.id = disb_pick.latest_disb_id
    LEFT JOIN (
      SELECT
        r.loan_application_id,
        MIN(r.due_date) AS repayment_due_date,
        MAX(r.paid_at) AS paid_date,
        MAX(r.amount) AS emi_amount,
        COALESCE(SUM(
          CASE WHEN r.status = 'pending' THEN r.amount ELSE 0 END
        ), 0) AS outstanding_amount,
        COALESCE(SUM(COALESCE(r.penalty_component, 0)), 0) AS penalty_amount,
        MAX(
          CASE
            WHEN r.status = 'pending' AND r.due_date < CURDATE()
              THEN DATEDIFF(CURDATE(), r.due_date)
            ELSE 0
          END
        ) AS max_dpd,
        SUM(CASE WHEN r.status = 'paid' THEN 1 ELSE 0 END) AS paid_emis,
        SUM(CASE WHEN r.status = 'pending' THEN 1 ELSE 0 END) AS pending_emis,
        CASE
          WHEN SUM(CASE WHEN r.status = 'paid' THEN 1 ELSE 0 END) > 0
            AND SUM(CASE WHEN r.status = 'pending' THEN 1 ELSE 0 END) = 0 THEN 'Paid'
          WHEN SUM(CASE WHEN r.status = 'pending' AND r.due_date < CURDATE() THEN 1 ELSE 0 END) > 0 THEN 'Overdue'
          WHEN SUM(CASE WHEN r.status = 'paid' THEN 1 ELSE 0 END) > 0
            AND SUM(CASE WHEN r.status = 'pending' THEN 1 ELSE 0 END) > 0 THEN 'Partial'
          WHEN SUM(CASE WHEN r.status = 'pending' THEN 1 ELSE 0 END) > 0 THEN 'Pending'
          ELSE ''
        END AS repayment_status
      FROM ${TABLES.REPAYMENTS} r
      GROUP BY r.loan_application_id
    ) rep ON rep.loan_application_id = app.id
    ${clause}
    ORDER BY app.created_at DESC
  `;

  return db.queryAll(query, params);
}

function rowToCsvLine(row) {
  const requestedAmount = row.RequestedAmount ?? row.PrincipalAmount ?? '';
  const deductions = row.TotalDeductions ?? row.ProcessingFeeAmount ?? '';
  const annualRoi = row.AnnualROI != null
    ? row.AnnualROI
    : (row.DailyInterestRate != null ? (Number(row.DailyInterestRate) * 365).toFixed(2) : '');

  return [
    row.ApplicationID,
    cleanField(row.LeadID),
    cleanField(row.LoanAccountID),
    cleanField(row.CustomerID),
    row.Status,
    formatDate(row.AppliedDate),
    formatDate(row.SubmittedDate),
    csvEscape(row.ApplicantName),
    cleanField(row.Mobile),
    cleanField(row.Email),
    formatDate(row.DOB),
    cleanField(row.Gender),
    cleanField(row.PanCard),
    cleanField(row.Aadhaar),
    csvEscape(resolveAddress(row)),
    cleanField(row.City),
    cleanField(row.State),
    cleanField(row.Pincode),
    csvEscape(row.CompanyName),
    row.Salary ?? '',
    row.RepeatCustomer ?? 'N',
    requestedAmount,
    row.ApprovedAmount ?? '',
    row.TenureDays ?? '',
    row.DailyInterestRate ?? '',
    annualRoi,
    row.InterestAmount ?? '',
    deductions,
    row.NetDisbursedAmount ?? '',
    row.TotalRepayment ?? '',
    formatDate(row.ApprovedDate),
    formatDate(row.OfferSentDate),
    formatDate(row.OfferAcceptedDate),
    formatDate(row.DisbursedDate),
    formatDate(row.RepaymentDueDate),
    formatDate(row.PaidDate),
    formatDate(row.ClosedDate),
    formatDate(row.RejectedDate),
    cleanField(row.RepaymentStatus),
    row.EmiAmount ?? '',
    row.PenaltyAmount ?? '',
    row.OutstandingAmount ?? '',
    row.MaxDpd ?? '',
    csvEscape(row.RejectionReason),
    cleanField(row.BreDecision),
    row.BreScore ?? '',
    cleanField(row.TelecallerName),
    cleanField(row.CreditManagerName),
    cleanField(row.UnderwriterName),
    cleanField(row.OperationsName),
    cleanField(row.MandateStatus),
    cleanField(row.EsignStatus),
    cleanField(row.BankName),
    cleanField(row.IfscCode),
    cleanField(row.AccountMasked),
    cleanField(row.DisbursalUtr),
  ].join(',');
}

async function exportMisCsv(category = 'all') {
  const rows = await fetchMisRows(category);
  let csv = `${MIS_HEADERS.join(',')}\n`;
  for (const row of rows) {
    csv += `${rowToCsvLine(row)}\n`;
  }
  const categoryLabel = category === 'pre_sanction'
    ? 'PreSanction'
    : category === 'post_disbursement'
      ? 'PostDisbursement'
      : 'All';
  const filename = `MIS_${categoryLabel}_${new Date().toISOString().split('T')[0]}.csv`;
  return { csv, filename };
}

module.exports = {
  MIS_HEADERS,
  fetchMisRows,
  exportMisCsv,
};
