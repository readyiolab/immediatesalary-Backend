/**
 * TransUnion CIBIL tradeline field catalogues (ownership, payment frequency,
 * asset classification, credit facility status). Unknown codes fall back to raw.
 */

const CIBIL_OWNERSHIP_LABELS = Object.freeze({
  1: 'Individual',
  I: 'Individual',
  2: 'Authorised User',
  A: 'Authorised User',
  3: 'Guarantor',
  G: 'Guarantor',
  4: 'Joint',
  J: 'Joint',
  5: 'Deceased',
});

const CIBIL_PAYMENT_FREQUENCY_LABELS = Object.freeze({
  '01': 'Weekly',
  '02': 'Fortnightly',
  '03': 'Monthly',
  '04': 'Quarterly',
  '05': 'Bullet / One-time',
  '06': 'Daily',
  '07': 'Half yearly',
  '08': 'Yearly',
  '09': 'On demand',
});

const CIBIL_ASSET_CLASSIFICATION_LABELS = Object.freeze({
  '01': 'Standard',
  STD: 'Standard',
  STANDARD: 'Standard',
  '02': 'Special Mention Account',
  SMA: 'Special Mention Account',
  'SMA-0': 'Special Mention Account – SMA-0',
  'SMA-1': 'Special Mention Account – SMA-1',
  'SMA-2': 'Special Mention Account – SMA-2',
  '03': 'Sub-standard',
  SUB: 'Sub-standard',
  'SUB-STANDARD': 'Sub-standard',
  '04': 'Doubtful',
  DBT: 'Doubtful',
  DOUBTFUL: 'Doubtful',
  '05': 'Loss',
  LSS: 'Loss',
  LOSS: 'Loss',
});

const CIBIL_CREDIT_FACILITY_STATUS_LABELS = Object.freeze({
  '00': 'Restructured',
  '02': 'Written-off',
  '03': 'Settled',
  '04': 'Post Write-off Settled',
  '05': 'Account Sold',
  '06': 'Written-off and Account Sold',
  '07': 'Account Purchased',
  '08': 'Account Purchased and Written Off',
  '09': 'Account Purchased and Settled',
  10: 'Account Purchased and Restructured',
  11: 'Restructured due to Natural Calamity',
  12: 'Restructured due to COVID-19',
  13: 'Suit Filed (Wilful Default)',
  14: 'Suit Filed (Non-Wilful)',
  15: 'Written-off and Suit Filed',
  CLEAR: 'Current',
  CURRENT: 'Current',
  ACTIVE: 'Current',
  A: 'Current',
  O: 'Current',
  OPEN: 'Current',
  C: 'Closed',
  CLOSED: 'Closed',
  CLS: 'Closed',
});

function normalizeOwnershipCode(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim();
  if (!s) return null;
  const upper = s.toUpperCase();
  if (CIBIL_OWNERSHIP_LABELS[upper] || CIBIL_OWNERSHIP_LABELS[s]) {
    return CIBIL_OWNERSHIP_LABELS[upper] ? upper : s;
  }
  const digits = s.replace(/\D/g, '');
  if (digits) return digits.slice(-1);
  return upper;
}

function labelForOwnership(code) {
  if (code == null || code === '') return null;
  const norm = normalizeOwnershipCode(code);
  if (!norm) return null;
  return (
    CIBIL_OWNERSHIP_LABELS[norm] ||
    CIBIL_OWNERSHIP_LABELS[String(norm).toUpperCase()] ||
    String(code).trim()
  );
}

function normalizePaymentFrequencyCode(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim();
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (digits) return digits.padStart(2, '0').slice(-2);
  return s.toUpperCase();
}

function labelForPaymentFrequency(code) {
  if (code == null || code === '') return null;
  const norm = normalizePaymentFrequencyCode(code);
  if (!norm) return null;
  return CIBIL_PAYMENT_FREQUENCY_LABELS[norm] || String(code).trim();
}

function normalizeAssetClassificationCode(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim();
  if (!s) return null;
  const upper = s.toUpperCase();
  if (CIBIL_ASSET_CLASSIFICATION_LABELS[upper]) return upper;
  // SMA-0 / SMA-1 / SMA-2 style
  const sma = upper.match(/^SMA[-\s]?([012])$/);
  if (sma) return `SMA-${sma[1]}`;
  const digits = s.replace(/\D/g, '');
  if (digits) return digits.padStart(2, '0').slice(-2);
  return upper;
}

function labelForAssetClassification(code) {
  if (code == null || code === '') return null;
  const norm = normalizeAssetClassificationCode(code);
  if (!norm) return null;
  return CIBIL_ASSET_CLASSIFICATION_LABELS[norm] || String(code).trim();
}

function normalizeCreditFacilityStatusCode(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim();
  if (!s) return null;
  const upper = s.toUpperCase();
  if (CIBIL_CREDIT_FACILITY_STATUS_LABELS[upper]) return upper;
  const digits = s.replace(/\D/g, '');
  if (digits) return digits.padStart(2, '0').slice(-2);
  return upper;
}

function labelForCreditFacilityStatus(code) {
  if (code == null || code === '') return null;
  const norm = normalizeCreditFacilityStatusCode(code);
  if (!norm) return null;
  return CIBIL_CREDIT_FACILITY_STATUS_LABELS[norm] || String(code).trim();
}

module.exports = {
  CIBIL_OWNERSHIP_LABELS,
  CIBIL_PAYMENT_FREQUENCY_LABELS,
  CIBIL_ASSET_CLASSIFICATION_LABELS,
  CIBIL_CREDIT_FACILITY_STATUS_LABELS,
  normalizeOwnershipCode,
  labelForOwnership,
  normalizePaymentFrequencyCode,
  labelForPaymentFrequency,
  normalizeAssetClassificationCode,
  labelForAssetClassification,
  normalizeCreditFacilityStatusCode,
  labelForCreditFacilityStatus,
};
