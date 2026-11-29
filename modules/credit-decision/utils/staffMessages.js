const VERDICT_LABELS = {
  PRE_APPROVED: 'Strong credit — suggested approval',
  APPROVED: 'Good case — suggested approval',
  REJECTED: 'Not eligible',
  MANUAL_REVIEW: 'Needs manager review',
  AWAITING_AA_CONSENT: 'Waiting for customer bank consent',
  AA_CONSENT_TIMEOUT: 'Bank consent not received in time',
};

const BAND_LABELS = {
  excellent: 'Strong (750+)',
  medium: 'Average',
  low: 'Weak',
  ntc: 'No credit history yet',
  unavailable: 'Bureau report not received',
};

const AA_CLEANLINESS_LABELS = {
  clean: 'Bank statement looks good',
  dirty: 'Bank statement has problems',
  borderline: 'Bank statement unclear',
};

function formatInr(amount) {
  if (amount == null || Number.isNaN(Number(amount))) return null;
  return `₹${Number(amount).toLocaleString('en-IN')}`;
}

function buildStaffSummary(graphResult) {
  const verdict = graphResult.finalVerdict;
  const band = graphResult.cibilBand;
  const amount = formatInr(graphResult.approvedAmount);
  const score = graphResult.compositeScore ?? graphResult.scorecard?.composite_score;

  switch (verdict) {
    case 'PRE_APPROVED':
      return amount
        ? `Credit score is strong. Suggested loan amount: ${amount}. You can recommend on the Decision tab.`
        : 'Credit score is strong. You can recommend on the Decision tab.';
    case 'APPROVED':
      return amount
        ? `Credit and bank look good${score != null ? ` (score ${score}/100)` : ''}. Suggested loan amount: ${amount}. You can recommend on the Decision tab.`
        : `Credit and bank look good${score != null ? ` (score ${score}/100)` : ''}. You can recommend on the Decision tab.`;
    case 'REJECTED':
      return 'Policy says this case should not be approved. Review the steps below, then reject on the Decision tab if you agree.';
    case 'MANUAL_REVIEW':
      if (band === 'unavailable' || graphResult.cibilReport?.bureau_pull_failed) {
        return 'Bureau report could not be pulled (Digitap rejected or blocked the request). Open the CRIF tab, then run credit check again. This is not a new-to-credit (NTC) result.';
      }
      return score != null
        ? `The system is not sure (score ${score}/100). Please read the fired rules below and decide on the Decision tab.`
        : 'The system is not sure. Please read the steps below and decide on the Decision tab.';
    case 'AWAITING_AA_CONSENT':
      if (band === 'ntc') {
        return 'Customer has no CIBIL score yet. Ask them to complete the Digitap secure bank link. When they say done, click “Check again after customer approves”.';
      }
      return 'Bank statement is needed. Share the Digitap secure bank link with the customer. When they say done, click “Check again after customer approves”.';
    case 'AA_CONSENT_TIMEOUT':
      return 'Customer did not approve bank access in time. Call them and run credit decision again, or reject on the Decision tab.';
    default:
      return VERDICT_LABELS[verdict] || 'Credit check completed.';
  }
}

function enrichStaffDisplay(graphResult) {
  return {
    final_verdict_label: VERDICT_LABELS[graphResult.finalVerdict] || graphResult.finalVerdict,
    cibil_band_label: BAND_LABELS[graphResult.cibilBand] || graphResult.cibilBand,
    aa_cleanliness_label: graphResult.aaCleanliness
      ? (AA_CLEANLINESS_LABELS[graphResult.aaCleanliness] || graphResult.aaCleanliness)
      : null,
    staff_summary: buildStaffSummary(graphResult),
  };
}

module.exports = {
  VERDICT_LABELS,
  BAND_LABELS,
  AA_CLEANLINESS_LABELS,
  buildStaffSummary,
  enrichStaffDisplay,
};
