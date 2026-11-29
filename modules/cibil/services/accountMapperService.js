const { createCanonicalShell } = require('../models/canonicalModel');
const codeMapping = require('./codeMappingService');
const N = require('./normalizerService');

/**
 * Map one LOS raw row (+ repayment/settlement aggregates) → canonical CIBIL record.
 */
async function mapLosRowToCanonical(raw, extras = {}, header = {}) {
  const canon = createCanonicalShell();
  const repay = extras.repayment || {};
  const settlement = extras.settlement || {};

  canon.meta.loan_application_id = raw.loan_application_id;
  canon.meta.user_id = raw.user_id;

  const name =
    raw.full_name ||
    raw.pan_full_name ||
    '';
  canon.consumer.name = N.normalizeName(name);
  canon.consumer.dob = N.formatDateDdmmyyyy(raw.dob || raw.pan_dob);
  canon.consumer.gender = await codeMapping.mapGender(raw.gender);

  const pan = raw.verified_pan || raw.pancard || '';
  canon.identification.pan = N.normalizePan(pan);
  // Other ID fields intentionally left empty (not in LOS) — positions preserved

  if (process.env.CIBIL_UNIVERSAL_ID_FROM_CUSTOMER_CODE === 'true' && raw.customer_code) {
    const digits = String(raw.customer_code).replace(/\D/g, '');
    canon.identification.universal_id = digits;
  }

  canon.contact.mobile = N.normalizeMobile(raw.user_mobile || raw.profile_mobile);
  canon.contact.email_1 = N.normalizeEmail(raw.personal_email || raw.user_email);
  canon.contact.email_2 = N.normalizeEmail(raw.office_email);

  const addr = N.sanitizeField(raw.current_address || raw.address || '');
  const city = N.sanitizeField(raw.city);
  canon.address.line_1 = [addr, city].filter(Boolean).join(', ');
  canon.address.state_code_1 = await codeMapping.mapState(raw.state);
  canon.address.pin_code_1 = N.normalizePincode(raw.pincode);
  canon.address.address_category_1 = await codeMapping.mapCode('address_category', 'permanent', '01');

  const accountNo = raw.loan_account_number || raw.lead_id || '';
  canon.account.member_code = header.memberId || process.env.CIBIL_MEMBER_ID || '';
  canon.account.member_short_name = header.shortName || process.env.CIBIL_SHORT_NAME || '';
  canon.account.account_number = N.sanitizeField(accountNo);
  canon.account.account_type = await codeMapping.mapCode(
    'account_type',
    raw.product_code || 'PERSONAL_LOAN',
    '05'
  );
  canon.account.ownership_indicator = await codeMapping.mapCode('ownership', 'individual', '1');
  canon.account.date_opened = N.formatDateDdmmyyyy(raw.disbursed_at);
  canon.account.date_last_payment = N.formatDateDdmmyyyy(repay.last_payment_at);
  canon.account.date_closed = N.formatDateDdmmyyyy(raw.closed_at);
  canon.account.date_reported =
    N.formatDateDdmmyyyy(header.reportingDate) ||
    N.formatDateDdmmyyyy(new Date());

  const sanctioned = raw.approved_amount ?? raw.principal_amount;
  canon.account.high_credit = N.toAmountInt(sanctioned);

  const outstanding =
    repay.outstanding_amount != null
      ? repay.outstanding_amount
      : raw.application_status === 'closed' || raw.application_status === 'settlement_closed' || raw.application_status === 'settled'
        ? 0
        : sanctioned;
  canon.account.current_balance = N.toAmountInt(outstanding);
  canon.account.amount_overdue = N.toAmountInt(repay.overdue_amount || 0);
  canon.account.dpd = N.padDpd(repay.max_dpd || 0);

  const rate =
    raw.approved_interest_rate != null && Number(raw.approved_interest_rate) > 0
      ? Number(raw.approved_interest_rate)
      : raw.applied_interest_rate_daily != null
        ? Number(raw.applied_interest_rate_daily) * 365
        : '';
  canon.account.interest_rate =
    rate === '' ? '' : String(Math.round(Number(rate) * 100) / 100);

  canon.account.repayment_tenure = raw.tenure_days
    ? String(raw.tenure_days)
    : raw.approved_tenure_months
      ? String(Number(raw.approved_tenure_months) * 30)
      : '';
  canon.account.emi_amount = N.toAmountInt(repay.next_emi_amount || '');
  canon.account.payment_frequency = await codeMapping.mapCode(
    'payment_frequency',
    raw.repayment_type || 'one_time',
    ''
  );
  canon.account.actual_payment_amount = N.toAmountInt(repay.paid_amount || '');

  if (settlement?.proposed_settlement_amount) {
    canon.account.settlement_amount = N.toAmountInt(settlement.proposed_settlement_amount);
  }

  canon.account.occupation_code = await codeMapping.mapCode(
    'occupation',
    raw.employment_type || 'salaried',
    '01'
  );
  canon.account.income = N.toAmountInt(raw.net_monthly_income || '');
  canon.account.net_gross_indicator = await codeMapping.mapCode('net_gross_income', 'net', 'N');
  canon.account.monthly_annual_indicator = await codeMapping.mapCode(
    'monthly_annual_income',
    'monthly',
    'M'
  );

  return canon;
}

/**
 * Flatten canonical → grid / legacy generator shape (Excel-like columns).
 */
function flattenCanonicalForGrid(canon, { maskSensitive = false } = {}) {
  const id = canon.identification || {};
  const c = canon.contact || {};
  const a = canon.address || {};
  const t = canon.account || {};
  const pan = maskSensitive ? N.maskPan(id.pan) : id.pan;
  const mobile = maskSensitive ? N.maskMobile(c.mobile) : c.mobile;
  const acct = maskSensitive ? N.maskAccount(t.account_number) : t.account_number;

  return {
    loanApplicationId: canon.meta.loan_application_id,
    userId: canon.meta.user_id,
    validationStatus: canon.meta.validation_status,
    // PN
    consumerName: canon.consumer.name,
    dob: canon.consumer.dob,
    gender: canon.consumer.gender,
    // ID
    pan,
    passportNumber: id.passport_number,
    passportIssueDate: id.passport_issue_date,
    passportExpiryDate: id.passport_expiry_date,
    voterId: id.voter_id,
    drivingLicense: id.driving_license,
    dlIssueDate: id.dl_issue_date,
    dlExpiryDate: id.dl_expiry_date,
    rationCard: id.ration_card,
    universalId: id.universal_id,
    additionalId1: id.additional_id_1,
    additionalId2: id.additional_id_2,
    // PT / EC
    mobile,
    residencePhone: c.residence,
    officePhone: c.office,
    email1: c.email_1,
    email2: c.email_2,
    // PA
    addressLine1: a.line_1,
    stateCode1: a.state_code_1,
    pinCode1: a.pin_code_1,
    addressCategory1: a.address_category_1,
    residenceCode1: a.residence_code_1,
    addressLine2: a.line_2,
    stateCode2: a.state_code_2,
    pinCode2: a.pin_code_2,
    // TL
    accountNumber: acct,
    accountType: t.account_type,
    ownershipIndicator: t.ownership_indicator,
    dateOpened: t.date_opened,
    dateLastPayment: t.date_last_payment,
    dateClosed: t.date_closed,
    dateReported: t.date_reported,
    highCredit: t.high_credit,
    currentBalance: t.current_balance,
    amountOverdue: t.amount_overdue,
    dpd: t.dpd,
    emiAmount: t.emi_amount,
    tenure: t.repayment_tenure,
    interestRate: t.interest_rate,
    settlementAmount: t.settlement_amount,
    paymentFrequency: t.payment_frequency,
    occupationCode: t.occupation_code,
    income: t.income,
    // legacy aliases for old generator
    idNumber: pan,
    idType: '01',
    phone: mobile,
    email: c.email_1,
    address: a.line_1,
    stateCode: a.state_code_1,
    pincode: a.pin_code_1,
    addressCategory: a.address_category_1,
    highCreditAmount: t.high_credit,
    overdueAmount: t.amount_overdue,
    dateLastPaymentLegacy: t.date_last_payment,
  };
}

module.exports = {
  mapLosRowToCanonical,
  flattenCanonicalForGrid,
};
