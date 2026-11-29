const N = require('./normalizerService');

/**
 * Structured CIBIL validation (field + business).
 * Returns { valid, errors[] } with segment/field/code/message/severity/action.
 */

function err({ segment, field, code, message, severity = 'error', action = '', loanId, accountNumber, customerId }) {
  return {
    segment,
    field,
    error_code: code,
    error_message: message,
    severity,
    recommended_action: action,
    loan_application_id: loanId || null,
    customer_id: customerId || null,
    account_number: accountNumber || '',
  };
}

function validateCanonical(canon) {
  const errors = [];
  const loanId = canon.meta?.loan_application_id;
  const customerId = canon.meta?.user_id;
  const accountNumber = canon.account?.account_number || '';

  const base = { loanId, customerId, accountNumber };

  if (!canon.consumer?.name) {
    errors.push(err({
      ...base,
      segment: 'PN',
      field: 'Consumer Name',
      code: 'PN_NAME_REQUIRED',
      message: 'Consumer name is required',
      action: 'Ensure KYC / profile full_name is populated',
    }));
  }

  if (!canon.consumer?.dob || !/^\d{8}$/.test(canon.consumer.dob)) {
    errors.push(err({
      ...base,
      segment: 'PN',
      field: 'Date of Birth',
      code: 'PN_DOB_INVALID',
      message: 'DOB must be DDMMYYYY',
      action: 'Update verified DOB on customer profile',
    }));
  }

  if (!['01', '02'].includes(String(canon.consumer?.gender || ''))) {
    errors.push(err({
      ...base,
      segment: 'PN',
      field: 'Gender',
      code: 'PN_GENDER_INVALID',
      message: 'Gender must map to 01 (Female) or 02 (Male)',
      action: 'Set profile gender to male/female or configure mapping',
    }));
  }

  const pan = canon.identification?.pan || '';
  if (!pan) {
    errors.push(err({
      ...base,
      segment: 'ID',
      field: 'Income Tax ID Number',
      code: 'ID_PAN_REQUIRED',
      message: 'PAN is required',
      action: 'Complete PAN verification for the customer',
    }));
  } else if (!N.isValidPan(pan)) {
    errors.push(err({
      ...base,
      segment: 'ID',
      field: 'Income Tax ID Number',
      code: 'ID_PAN_FORMAT',
      message: 'Invalid PAN format',
      action: 'Correct PAN on KYC record (AAAAA9999A)',
    }));
  }

  if (!canon.contact?.mobile || canon.contact.mobile.length !== 10) {
    errors.push(err({
      ...base,
      segment: 'PT',
      field: 'Telephone No. Mobile',
      code: 'PT_MOBILE_INVALID',
      message: 'Valid 10-digit mobile is required',
      action: 'Update customer mobile number',
    }));
  }

  if (canon.contact?.email_1 && !N.isValidEmail(canon.contact.email_1)) {
    errors.push(err({
      ...base,
      segment: 'EC',
      field: 'Email ID 1',
      code: 'EC_EMAIL_INVALID',
      message: 'Invalid email format',
      action: 'Fix personal_email on profile',
    }));
  }

  if (!canon.address?.line_1) {
    errors.push(err({
      ...base,
      segment: 'PA',
      field: 'Address Line 1',
      code: 'PA_ADDRESS_REQUIRED',
      message: 'Address is required',
      action: 'Populate current_address / address on profile',
    }));
  }

  if (!canon.address?.state_code_1) {
    errors.push(err({
      ...base,
      segment: 'PA',
      field: 'State Code 1',
      code: 'PA_STATE_UNMAPPED',
      message: 'LOS state has no CIBIL mapping',
      action: 'Configure state mapping in tbl_cibil_code_mappings',
    }));
  }

  if (!N.isValidPincode(canon.address?.pin_code_1)) {
    errors.push(err({
      ...base,
      segment: 'PA',
      field: 'PIN Code 1',
      code: 'PA_PIN_INVALID',
      message: 'PIN must be 6 digits',
      action: 'Update profile pincode',
    }));
  }

  if (!canon.account?.account_number) {
    errors.push(err({
      ...base,
      segment: 'TL',
      field: 'Curr/New Account No.',
      code: 'TL_ACCOUNT_REQUIRED',
      message: 'Loan account number is required',
      action: 'Ensure LAN is assigned at disbursement',
    }));
  }

  if (!canon.account?.account_type) {
    errors.push(err({
      ...base,
      segment: 'TL',
      field: 'Account Type',
      code: 'TL_ACCOUNT_TYPE_UNMAPPED',
      message: 'LOS product has no CIBIL account type mapping',
      action: 'Configure account_type mapping for the product code',
    }));
  }

  if (!canon.account?.date_opened) {
    errors.push(err({
      ...base,
      segment: 'TL',
      field: 'Date Opened/Disbursed',
      code: 'TL_DATE_OPENED_REQUIRED',
      message: 'Disbursement date is required',
      action: 'Loan must be disbursed before reporting',
    }));
  }

  const high = Number(canon.account?.high_credit);
  if (!Number.isFinite(high) || high < 0) {
    errors.push(err({
      ...base,
      segment: 'TL',
      field: 'High Credit/Sanctioned Amt',
      code: 'TL_HIGH_CREDIT_INVALID',
      message: 'Sanctioned amount must be a non-negative number',
      action: 'Check approved_amount / principal_amount',
    }));
  }

  const bal = Number(canon.account?.current_balance);
  if (!Number.isFinite(bal) || bal < 0) {
    errors.push(err({
      ...base,
      segment: 'TL',
      field: 'Current Balance',
      code: 'TL_BALANCE_INVALID',
      message: 'Current balance must be a non-negative number',
      action: 'Check repayment outstanding calculation',
    }));
  }

  const overdue = Number(canon.account?.amount_overdue || 0);
  if (!Number.isFinite(overdue) || overdue < 0) {
    errors.push(err({
      ...base,
      segment: 'TL',
      field: 'Amt Overdue',
      code: 'TL_OVERDUE_INVALID',
      message: 'Overdue amount cannot be negative',
      action: 'Recalculate overdue from repayments',
    }));
  }

  const dpd = canon.account?.dpd;
  if (dpd !== '' && dpd != null) {
    const dpdNum = parseInt(dpd, 10);
    if (!Number.isFinite(dpdNum) || dpdNum < 0) {
      errors.push(err({
        ...base,
        segment: 'TL',
        field: 'No of Days Past Due',
        code: 'TL_DPD_INVALID',
        message: 'DPD cannot be negative or non-numeric',
        action: 'Recalculate DPD from due dates',
      }));
    }
  }

  // Business: date closed >= date opened when both present
  if (canon.account?.date_closed && canon.account?.date_opened) {
    const opened = canon.account.date_opened;
    const closed = canon.account.date_closed;
    if (/^\d{8}$/.test(opened) && /^\d{8}$/.test(closed)) {
      const o = opened.slice(4) + opened.slice(2, 4) + opened.slice(0, 2);
      const c = closed.slice(4) + closed.slice(2, 4) + closed.slice(0, 2);
      if (c < o) {
        errors.push(err({
          ...base,
          segment: 'TL',
          field: 'Date Closed',
          code: 'TL_DATE_CLOSED_BEFORE_OPEN',
          message: 'Date Closed cannot be before Date Opened',
          action: 'Correct closed_at / disbursed_at on the loan',
        }));
      }
    }
  }

  if (canon.account?.date_reported && canon.account?.date_opened) {
    const opened = canon.account.date_opened;
    const reported = canon.account.date_reported;
    if (/^\d{8}$/.test(opened) && /^\d{8}$/.test(reported)) {
      const o = opened.slice(4) + opened.slice(2, 4) + opened.slice(0, 2);
      const r = reported.slice(4) + reported.slice(2, 4) + reported.slice(0, 2);
      if (r < o) {
        errors.push(err({
          ...base,
          segment: 'TL',
          field: 'Date Reported',
          code: 'TL_DATE_REPORTED_BEFORE_OPEN',
          message: 'Date Reported cannot be before Date Opened',
          action: 'Use a reporting date on or after disbursement',
        }));
      }
    }
  }

  const hardErrors = errors.filter((e) => e.severity === 'error');
  return {
    valid: hardErrors.length === 0,
    errors,
  };
}

module.exports = {
  validateCanonical,
  err,
};
