/**
 * Structured CAM particulars catalog (two-column / sectioned layout).
 * role: input = CM editable; calculated = engine output (read-only in UI)
 */

const FIELD_DEFS = [
  // Salary
  { key: 'salary_credit_amount_1', label: 'Salary Credit Amount 1 (Rs.)', type: 'number', role: 'input', section: 'salary' },
  { key: 'salary_credit_amount_2', label: 'Salary Credit Amount 2 (Rs.)', type: 'number', role: 'input', section: 'salary' },
  { key: 'salary_credit_amount_3', label: 'Salary Credit Amount 3 (Rs.)', type: 'number', role: 'input', section: 'salary' },
  { key: 'salary_credit_date_1', label: 'Salary Credit Date 1', type: 'date', role: 'input', section: 'salary' },
  { key: 'salary_credit_date_2', label: 'Salary Credit Date 2', type: 'date', role: 'input', section: 'salary' },
  { key: 'salary_credit_date_3', label: 'Salary Credit Date 3', type: 'date', role: 'input', section: 'salary' },
  { key: 'avg_salary', label: 'Average Salary (Rs.)', type: 'number', role: 'calculated', section: 'salary' },
  { key: 'appraised_salary', label: 'Appraised Salary (Rs.)', type: 'number', role: 'input', section: 'salary' },
  { key: 'appraisal_method', label: 'Appraisal Method', type: 'text', role: 'calculated', section: 'salary' },
  { key: 'salary_variance', label: 'Salary Variance', type: 'select', options: ['HIGH', 'MEDIUM', 'LOW', '-'], role: 'calculated', section: 'salary' },
  { key: 'salary_on_time', label: 'Salary on Time', type: 'select', options: ['HIGH', 'MEDIUM', 'LOW', '-'], role: 'calculated', section: 'salary' },
  { key: 'next_pay_date', label: 'Next Pay Date', type: 'date', role: 'calculated', section: 'salary' },

  // Affordability
  { key: 'appraised_obligations', label: 'Appraised Obligations (Rs.)', type: 'number', role: 'input', section: 'affordability' },
  { key: 'eligible_foir_pct', label: 'Eligible FOIR (%)', type: 'number', role: 'input', section: 'affordability' },
  { key: 'foir_income', label: 'FOIR Income (Rs.)', type: 'number', role: 'calculated', section: 'affordability' },
  { key: 'eligible_loan', label: 'Eligible Loan (Rs.)', type: 'number', role: 'calculated', section: 'affordability' },

  // Loan decision
  { key: 'loan_applied', label: 'Loan Applied (Rs.)', type: 'number', role: 'input', section: 'loan' },
  { key: 'loan_recommended', label: 'Loan Recommended (Rs.)', type: 'number', role: 'calculated', section: 'loan' },
  { key: 'loan_recommended_override', label: 'Override Recommended', type: 'yesno', role: 'input', section: 'loan' },
  { key: 'recommendation_reason', label: 'Recommendation Reason', type: 'text', role: 'calculated', section: 'loan' },
  { key: 'final_foir_pct', label: 'Final FOIR (%)', type: 'number', role: 'calculated', section: 'loan' },
  { key: 'foir_difference_pct', label: 'FOIR Difference (%)', type: 'number', role: 'calculated', section: 'loan' },
  { key: 'foir_enhanced_by_pct', label: 'FOIR Difference (%)', type: 'number', role: 'calculated', section: 'loan' },

  // Fees & payout
  { key: 'admin_fee_pct', label: 'Admin Fee (%)', type: 'number', role: 'input', section: 'fees' },
  { key: 'gst_pct', label: 'GST (%)', type: 'number', role: 'input', section: 'fees' },
  { key: 'roi_pct', label: 'ROI (%)', type: 'number', role: 'input', section: 'fees' },
  { key: 'roi_frequency', label: 'ROI Frequency', type: 'text', role: 'calculated', section: 'fees' },
  { key: 'penal_roi', label: 'Penal ROI (%)', type: 'number', role: 'input', section: 'fees' },
  { key: 'disbursal_date', label: 'Disbursal Date', type: 'date', role: 'input', section: 'fees' },
  { key: 'repay_date', label: 'Repay Date', type: 'date', role: 'input', section: 'fees' },
  { key: 'repay_date_override', label: 'Override repay date?', type: 'yesno', role: 'input', section: 'fees' },
  { key: 'tenure_days', label: 'Tenure (days)', type: 'number', role: 'calculated', section: 'fees' },
  { key: 'tenure_days_override', label: 'Override tenure?', type: 'yesno', role: 'input', section: 'fees' },
  { key: 'admin_fee_amount', label: 'Admin Fee (Rs.)', type: 'number', role: 'calculated', section: 'fees' },
  { key: 'gst_amount', label: 'GST Amount (Rs.)', type: 'number', role: 'calculated', section: 'fees' },
  { key: 'total_admin_fee', label: 'Total Admin Fee (Rs.)', type: 'number', role: 'calculated', section: 'fees' },
  { key: 'net_admin_fee', label: 'Net Admin Fee (Rs.)', type: 'number', role: 'calculated', section: 'fees' },
  { key: 'net_disb_amount', label: 'Net Disb. Amount (Rs.)', type: 'number', role: 'calculated', section: 'fees' },
  { key: 'interest_amount', label: 'Interest (Rs.)', type: 'number', role: 'calculated', section: 'fees' },
  { key: 'repay_amount', label: 'Repay Amount (Rs.)', type: 'number', role: 'calculated', section: 'fees' },

  // Risk & remarks
  { key: 'cibil_score', label: 'CIBIL Score', type: 'text', role: 'input', section: 'risk' },
  { key: 'lw_score', label: 'LW Score', type: 'text', role: 'input', section: 'risk' },
  { key: 'ntc', label: 'NTC', type: 'text', role: 'input', section: 'risk' },
  { key: 'running_other_payday_loan', label: 'Running other Payday loan', type: 'yesno', role: 'input', section: 'risk' },
  { key: 'delay_other_loans_30d', label: 'Delay in other loans in last 30 days', type: 'yesno', role: 'input', section: 'risk' },
  { key: 'city_category', label: 'City category', type: 'select', options: ['A', 'B', 'C', '-'], role: 'input', section: 'risk' },
  { key: 'job_stability', label: 'Job stability', type: 'text', role: 'input', section: 'risk' },
  { key: 'borrower_age', label: 'Borrower Age (years)', type: 'number', role: 'input', section: 'risk' },
  { key: 'end_use', label: 'End Use', type: 'text', role: 'input', section: 'risk' },
  { key: 'scheme', label: 'Scheme', type: 'text', role: 'input', section: 'risk' },
  { key: 'b2b_no', label: 'B2B NO.', type: 'text', role: 'input', section: 'risk' },
  { key: 'b2b_disbursal', label: 'B2B Disbursal', type: 'text', role: 'input', section: 'risk' },
  { key: 'risk_profile', label: 'Risk Profile', type: 'select', options: ['LOW', 'MEDIUM', 'HIGH', '-'], role: 'calculated', section: 'risk' },
  { key: 'decision', label: 'Decision', type: 'select', options: ['APPROVE', 'REFER', 'REJECT', '-'], role: 'calculated', section: 'risk' },
  { key: 'decision_reason', label: 'Decision Reason', type: 'text', role: 'calculated', section: 'risk' },
  { key: 'calc_config_version', label: 'Policy Version', type: 'text', role: 'calculated', section: 'risk' },
  { key: 'deviations', label: 'Deviations', type: 'textarea', role: 'input', section: 'risk' },
  { key: 'remark', label: 'Remark', type: 'textarea', role: 'input', section: 'risk' },
];

const SECTIONS = [
  { id: 'salary', title: '1. Salary', hint: 'Enter last 3 salary credits — Appraised Salary defaults to the highest; editable / pick any of the three' },
  { id: 'affordability', title: '2. Affordability (FOIR)', hint: 'Obligations and eligible FOIR % drive how much the customer can borrow' },
  { id: 'loan', title: '3. Loan decision', hint: 'Applied amount vs policy caps → recommended loan' },
  { id: 'fees', title: '4. Fees & repayment', hint: 'Fee % and dates → net disbursal, interest, repay amount' },
  { id: 'risk', title: '5. Risk & remarks', hint: 'Bureau and flags → risk profile and decision' },
];

/** Legacy left/right for older UIs */
const LEFT_FIELDS = FIELD_DEFS.filter((f) =>
  [
    'cibil_score', 'running_other_payday_loan', 'job_stability',
    'salary_credit_date_1', 'salary_credit_date_2', 'salary_credit_date_3',
    'next_pay_date', 'salary_variance', 'appraised_salary', 'borrower_age', 'lw_score',
    'eligible_foir_pct', 'loan_applied', 'final_foir_pct', 'admin_fee_pct', 'total_admin_fee',
    'gst_pct', 'net_admin_fee', 'net_disb_amount', 'penal_roi', 'risk_profile', 'b2b_no', 'remark',
  ].includes(f.key)
);

const RIGHT_FIELDS = FIELD_DEFS.filter((f) => !LEFT_FIELDS.find((l) => l.key === f.key));

const ALL_FIELD_KEYS = FIELD_DEFS.map((f) => f.key);

function emptyParticulars() {
  const out = {};
  ALL_FIELD_KEYS.forEach((k) => {
    out[k] = '';
  });
  return out;
}

function normalizeParticulars(input = {}) {
  const base = emptyParticulars();
  if (!input || typeof input !== 'object') return base;
  ALL_FIELD_KEYS.forEach((k) => {
    if (input[k] !== undefined && input[k] !== null) {
      base[k] = String(input[k]);
    }
  });
  return base;
}

function fieldsBySection(sectionId) {
  return FIELD_DEFS.filter((f) => f.section === sectionId);
}

function isCalculatedKey(key) {
  const f = FIELD_DEFS.find((x) => x.key === key);
  return f?.role === 'calculated';
}

module.exports = {
  FIELD_DEFS,
  SECTIONS,
  LEFT_FIELDS,
  RIGHT_FIELDS,
  ALL_FIELD_KEYS,
  emptyParticulars,
  normalizeParticulars,
  fieldsBySection,
  isCalculatedKey,
};
