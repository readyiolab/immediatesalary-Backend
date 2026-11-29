const crypto = require('crypto');
const moment = require('moment');
const N = require('../normalizerService');

/**
 * Spec-gated TUDF assembler.
 * Field layout follows the operational Excel / existing pipe segments.
 * Official length/position rules belong in modules/cibil/spec/ when supplied.
 *
 * Empty fields remain as empty tokens between pipes (never collapsed).
 */

const SPEC_VERSION = process.env.CIBIL_TUDF_VERSION || '3.0';
const SPEC_PENDING = process.env.CIBIL_SPEC_LOADED !== 'true';

function joinFields(fields) {
  return fields.map((f) => (f === null || f === undefined ? '' : String(f))).join('|');
}

function buildHeader(config = {}) {
  const memberId = config.memberId || config.memberCode || process.env.CIBIL_MEMBER_ID || '';
  const shortName = config.shortName || process.env.CIBIL_SHORT_NAME || '';
  const cycle = config.cycleCode || config.cycle || process.env.CIBIL_CYCLE_IDENT || 'NB';
  const reportingDate =
    config.reportingDateDdmmyyyy ||
    N.formatDateDdmmyyyy(config.reportingDate) ||
    moment().format('DDMMYYYY');
  const reportingTime = moment().format('HHmmss');
  const auth = config.authenticationMethod || process.env.CIBIL_AUTH_METHOD || 'A';
  const passwordRef = config.reportingPassword ? '***' : '';
  const futureUse = config.futureUse || '';
  const memberData = config.memberData || '';

  // Operational header row (Excel Header Segment). Password never written in clear.
  return joinFields([
    'TUDF',
    memberId,
    shortName,
    cycle,
    reportingDate,
    reportingTime,
    SPEC_VERSION,
    auth,
    passwordRef,
    futureUse,
    memberData,
  ]);
}

function buildPN(canon) {
  return joinFields([
    'PN',
    N.sanitizeField(canon.consumer?.name),
    canon.consumer?.dob || '',
    canon.consumer?.gender || '',
  ]);
}

function buildID(canon) {
  const id = canon.identification || {};
  return joinFields([
    'ID',
    id.pan ? '01' : '',
    id.pan || '',
    id.passport_number || '',
    id.passport_issue_date || '',
    id.passport_expiry_date || '',
    id.voter_id || '',
    id.driving_license || '',
    id.dl_issue_date || '',
    id.dl_expiry_date || '',
    id.ration_card || '',
    id.universal_id || '',
    id.additional_id_1 || '',
    id.additional_id_2 || '',
  ]);
}

function buildPT(canon) {
  const c = canon.contact || {};
  return joinFields([
    'PT',
    c.mobile || '',
    c.residence || '',
    c.office || '',
    c.extension_office || '',
    c.other || '',
    c.extension_other || '',
  ]);
}

function buildEC(canon) {
  const c = canon.contact || {};
  return joinFields(['EC', c.email_1 || '', c.email_2 || '']);
}

function buildPA(canon) {
  const a = canon.address || {};
  return joinFields([
    'PA',
    N.sanitizeField(a.line_1),
    a.state_code_1 || '',
    a.pin_code_1 || '',
    a.address_category_1 || '',
    a.residence_code_1 || '',
    N.sanitizeField(a.line_2),
    a.state_code_2 || '',
    a.pin_code_2 || '',
    a.address_category_2 || '',
    a.residence_code_2 || '',
  ]);
}

function buildTL(canon) {
  const t = canon.account || {};
  return joinFields([
    'TL',
    t.member_code || '',
    t.member_short_name || '',
    t.account_number || '',
    t.account_type || '',
    t.ownership_indicator || '',
    t.date_opened || '',
    t.date_last_payment || '',
    t.date_closed || '',
    t.date_reported || '',
    t.high_credit || '',
    t.current_balance || '',
    t.amount_overdue || '',
    t.dpd || '',
    t.old_member_code || '',
    t.old_member_short_name || '',
    t.old_account_number || '',
    t.old_account_type || '',
    t.old_ownership || '',
    t.suit_filed || '',
    t.credit_facility_status || '',
    t.asset_classification || '',
    t.collateral_value || '',
    t.collateral_type || '',
    t.credit_limit || '',
    t.cash_limit || '',
    t.interest_rate || '',
    t.repayment_tenure || '',
    t.emi_amount || '',
    t.written_off_total || '',
    t.written_off_principal || '',
    t.settlement_amount || '',
    t.payment_frequency || '',
    t.actual_payment_amount || '',
    t.occupation_code || '',
    t.income || '',
    t.net_gross_indicator || '',
    t.monthly_annual_indicator || '',
  ]);
}

function buildConsumerRow(canon) {
  // Order mirrors Excel segments: PN, ID, PT, EC, PA, TL
  return [buildPN(canon), buildID(canon), buildPT(canon), buildEC(canon), buildPA(canon), buildTL(canon)].join('|');
}

function generateTudfFromCanonicals(canonicals, config = {}) {
  const lines = [buildHeader(config)];
  let success = 0;
  let skip = 0;

  for (const canon of canonicals || []) {
    if (!canon?.consumer?.name || !canon?.account?.account_number) {
      skip += 1;
      continue;
    }
    lines.push(buildConsumerRow(canon));
    success += 1;
  }

  const content = lines.join('\n');
  const hash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
  const memberId = config.memberId || config.memberCode || process.env.CIBIL_MEMBER_ID || 'MEMBER';
  const datePart = config.reportingDateDdmmyyyy || moment().format('DDMMYYYY');
  const fileName = `CIBIL_TUDF_${memberId}_${datePart}.txt`;

  return {
    content,
    fileName,
    fileSize: Buffer.byteLength(content, 'utf8'),
    fileHash: hash,
    recordCount: success,
    skipCount: skip,
    specPending: SPEC_PENDING,
    specVersion: SPEC_VERSION,
  };
}

/** Round-trip helper for empty-field tests */
function countPipes(line) {
  return (String(line).match(/\|/g) || []).length;
}

module.exports = {
  SPEC_VERSION,
  SPEC_PENDING,
  joinFields,
  buildHeader,
  buildPN,
  buildID,
  buildPT,
  buildEC,
  buildPA,
  buildTL,
  buildConsumerRow,
  generateTudfFromCanonicals,
  countPipes,
};
