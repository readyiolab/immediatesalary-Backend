const CUSTOMER_REJECTION_INTRO =
  "We're sorry, but your loan application could not be approved at this time.";

const REJECTION_REASONS = [
  { id: 'low_credit_score', label: 'Low credit score' },
  { id: 'insufficient_income', label: 'Insufficient income' },
  { id: 'high_debt_burden', label: 'High debt burden / FOIR exceeded' },
  { id: 'employment_verification_failed', label: 'Employment verification failed' },
  { id: 'bank_income_mismatch', label: 'Bank statement / income mismatch' },
  { id: 'kyc_document_mismatch', label: 'KYC or document mismatch' },
  { id: 'fraud_suspicious', label: 'Fraud or suspicious activity' },
  { id: 'policy_geographic', label: 'Policy / geographic restriction' },
  { id: 'existing_overdue', label: 'Existing overdue with other lenders' },
  { id: 'other', label: 'Other', requiresNote: true },
];

const REJECTION_REASON_LABELS = REJECTION_REASONS.map((r) => r.label);

function buildRejectionReasonMessage(selectedLabels, additionalNote = '') {
  const labels = (selectedLabels || []).filter(Boolean);
  const note = String(additionalNote || '').trim();
  let message = `${CUSTOMER_REJECTION_INTRO} Reasons: ${labels.join('; ')}`;
  if (note) {
    message += `. Note: ${note}`;
  }
  return message;
}

function isValidRejectionReason(rejectionReason) {
  const text = String(rejectionReason || '').trim();
  if (!text.includes(CUSTOMER_REJECTION_INTRO)) return false;
  return REJECTION_REASON_LABELS.some((label) => text.includes(label));
}

module.exports = {
  CUSTOMER_REJECTION_INTRO,
  REJECTION_REASONS,
  REJECTION_REASON_LABELS,
  buildRejectionReasonMessage,
  isValidRejectionReason,
};
