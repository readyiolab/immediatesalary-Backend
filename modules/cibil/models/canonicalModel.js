/**
 * Canonical CIBIL record (LOS → TUDF intermediate).
 * Empty string '' means EMPTY field — never omit keys needed for position-sensitive output.
 */

function emptyIdSegment() {
  return {
    pan: '',
    passport_number: '',
    passport_issue_date: '',
    passport_expiry_date: '',
    voter_id: '',
    driving_license: '',
    dl_issue_date: '',
    dl_expiry_date: '',
    ration_card: '',
    universal_id: '',
    additional_id_1: '',
    additional_id_2: '',
    ckyc: '',
    nrega: '',
  };
}

function emptyContact() {
  return {
    mobile: '',
    residence: '',
    office: '',
    extension_office: '',
    other: '',
    extension_other: '',
    email_1: '',
    email_2: '',
  };
}

function emptyAddress() {
  return {
    line_1: '',
    state_code_1: '',
    pin_code_1: '',
    address_category_1: '',
    residence_code_1: '',
    line_2: '',
    state_code_2: '',
    pin_code_2: '',
    address_category_2: '',
    residence_code_2: '',
  };
}

function emptyAccount() {
  return {
    member_code: '',
    member_short_name: '',
    account_number: '',
    account_type: '',
    ownership_indicator: '',
    date_opened: '',
    date_last_payment: '',
    date_closed: '',
    date_reported: '',
    high_credit: '',
    current_balance: '',
    amount_overdue: '',
    dpd: '',
    old_member_code: '',
    old_member_short_name: '',
    old_account_number: '',
    old_account_type: '',
    old_ownership: '',
    suit_filed: '',
    credit_facility_status: '',
    asset_classification: '',
    collateral_value: '',
    collateral_type: '',
    credit_limit: '',
    cash_limit: '',
    interest_rate: '',
    repayment_tenure: '',
    emi_amount: '',
    written_off_total: '',
    written_off_principal: '',
    settlement_amount: '',
    payment_frequency: '',
    actual_payment_amount: '',
    occupation_code: '',
    income: '',
    net_gross_indicator: '',
    monthly_annual_indicator: '',
  };
}

function createCanonicalShell() {
  return {
    meta: {
      loan_application_id: null,
      user_id: null,
      validation_status: 'pending',
    },
    consumer: {
      name: '',
      dob: '',
      gender: '',
    },
    identification: emptyIdSegment(),
    contact: emptyContact(),
    address: emptyAddress(),
    account: emptyAccount(),
  };
}

module.exports = {
  createCanonicalShell,
  emptyIdSegment,
  emptyContact,
  emptyAddress,
  emptyAccount,
};
