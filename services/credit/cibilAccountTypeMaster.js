/**
 * TransUnion CIBIL account type codes (enquiry / reporting catalogue).
 * Unknown codes resolve to the raw code string.
 */
const CIBIL_ACCOUNT_TYPE_LABELS = Object.freeze({
  '00': 'Other',
  '01': 'Auto Loan (Personal)',
  '02': 'Housing Loan',
  '03': 'Property Loan',
  '04': 'Loan Against Shares / Securities',
  '05': 'Personal Loan',
  '06': 'Consumer Loan',
  '07': 'Gold Loan',
  '08': 'Education Loan',
  '09': 'Loan to Professional',
  10: 'Credit Card',
  11: 'Leasing',
  12: 'Overdraft',
  13: 'Two-Wheeler Loan',
  14: 'Non-Funded Credit Facility',
  15: 'Loan Against Bank Deposits',
  16: 'Fleet Card',
  17: 'Commercial Vehicle Loan',
  18: 'Telecom – Wireless',
  19: 'Telecom – Broadband',
  20: 'Telecom – Landline',
  21: 'Seller Financing',
  23: 'GECL Loan – Secured',
  24: 'GECL Loan – Unsecured',
  31: 'Secured Credit Card',
  32: 'Used Car Loan',
  33: 'Construction Equipment Loan',
  34: 'Tractor Loan',
  35: 'Corporate Credit Card',
  36: 'Kisan Credit Card',
  37: 'Loan on Credit Card',
  38: 'PM Jan Dhan Yojana – Overdraft',
  39: 'MUDRA Loan – Shishu / Kishor / Tarun',
  40: 'Microfinance – Business Loan',
  41: 'Microfinance – Personal Loan',
  42: 'Microfinance – Housing Loan',
  43: 'Microfinance – Others',
  44: 'PMAY – Credit Linked Subsidy Scheme',
  45: 'P2P Personal Loan',
  46: 'P2P Auto Loan',
  47: 'P2P Education Loan',
  50: 'Business Loan – Secured',
  51: 'Business Loan – General',
  52: 'Business Loan – Priority Sector – Small Business',
  53: 'Business Loan – Priority Sector – Agriculture',
  54: 'Business Loan – Priority Sector – Others',
  55: 'Business Non-Funded Credit Facility – General',
  56: 'Business Non-Funded Credit Facility – Priority Sector – Small Business',
  57: 'Business Non-Funded Credit Facility – Priority Sector – Agriculture',
  58: 'Business Non-Funded Credit Facility – Priority Sector – Others',
  59: 'Business Loan Against Bank Deposits',
  60: 'Staff Loan',
  61: 'Business Loan – Unsecured',
  69: 'Short-Term Personal Loan – Unsecured',
  70: 'Priority Sector Gold Loan – Secured',
  71: 'Temporary Overdraft – Unsecured',
});

function normalizeAccountTypeCode(raw) {
  if (raw == null || raw === '') return null;
  const digits = String(raw).replace(/\D/g, '');
  if (!digits) return String(raw).trim() || null;
  return digits.padStart(2, '0').slice(-2);
}

function labelForAccountType(code) {
  const norm = normalizeAccountTypeCode(code);
  if (!norm) return null;
  return CIBIL_ACCOUNT_TYPE_LABELS[norm] || norm;
}

module.exports = {
  CIBIL_ACCOUNT_TYPE_LABELS,
  normalizeAccountTypeCode,
  labelForAccountType,
};
