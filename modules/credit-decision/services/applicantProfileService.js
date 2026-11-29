const db = require('../../../config/database');
const TABLES = require('../../../config/tables');

function computeAge(dob) {
  if (!dob) return null;
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return null;
  return Math.floor((Date.now() - birth.getTime()) / (365.25 * 24 * 60 * 60 * 1000));
}

async function buildApplicantProfile(application) {
  const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [application.user_id]);

  const monthlyIncome = profile?.net_monthly_income || application.monthly_income || null;
  const loanAmount = application.principal_amount || application.requested_amount || application.approved_amount;
  const tenureDays = application.tenure_days || null;

  return {
    application_id: application.id,
    application_number: application.lead_id || application.loan_account_number || null,
    lead_id: application.lead_id || null,
    loan_account_number: application.loan_account_number || null,
    user_id: application.user_id,
    name: profile?.full_name || null,
    age: computeAge(profile?.dob),
    pan: profile?.pancard || null,
    monthly_income: monthlyIncome != null ? Number(monthlyIncome) : null,
    employment_type: profile?.employment_type || application.employment_type || null,
    loan_amount: loanAmount != null ? Number(loanAmount) : null,
    tenure_days: tenureDays != null ? Number(tenureDays) : null,
    purpose: application.purpose || application.purpose_description || null,
    product_id: application.product_id || null,
    is_fraud_flag: Boolean(application.is_fraud_flag),
    is_repeat_customer: Boolean(application.is_repeat_customer),
  };
}

module.exports = { buildApplicantProfile };
