/**
 * Loan Book MIS constants shared by the query layer, calculation engine and export.
 */

/** Application statuses that represent a disbursed loan (one Loan Book row each). */
const LOAN_BOOK_APPLICATION_STATUSES = ['disbursed', 'closed', 'closed_without_full_penalty', 'settlement_closed', 'defaulted', 'overdue', 'settled'];
const LOAN_BOOK_APPLICATION_STATUSES_SQL = LOAN_BOOK_APPLICATION_STATUSES.map((s) => `'${s}'`).join(', ');

/** System statuses that mean the loan has been closed in the core loan workflow. */
const SYSTEM_CLOSED_STATUSES = ['closed', 'closed_without_full_penalty', 'settlement_closed', 'settled'];

const LOAN_STATUS = Object.freeze({
  ACTIVE: 'Active',
  OVERDUE: 'Overdue',
  CLOSED: 'Closed',
});

const CLOSURE_TYPE = Object.freeze({
  REGULAR: 'Regular',
  PRE_CLOSED: 'Pre-closed',
  WAIVER: 'Waiver',
  SETTLEMENT: 'Settlement',
  OTHER: 'Other',
});

const LOAN_TYPE = Object.freeze({
  FRESH: 'Fresh',
  REPEAT: 'Repeat',
});

/** DPD buckets for outstanding loans (inclusive lower bound). */
const DPD_BUCKETS = Object.freeze([
  { label: '1-7', min: 1, max: 7 },
  { label: '8-30', min: 8, max: 30 },
  { label: '31-60', min: 31, max: 60 },
  { label: '61-90', min: 61, max: 90 },
  { label: '91-180', min: 91, max: 180 },
  { label: '181+', min: 181, max: Infinity },
]);

const DPD_BUCKET_CLOSED = 'Closed';
const DPD_BUCKET_CURRENT = 'Current';

/** Every bucket reported by the DPD summary, in display order. */
const ALL_DPD_BUCKETS = Object.freeze([
  DPD_BUCKET_CLOSED,
  DPD_BUCKET_CURRENT,
  ...DPD_BUCKETS.map((b) => b.label),
]);

const DATA_CHECK_OK = 'OK';
const DATA_CHECK_ERROR = 'ERROR';

/**
 * Source-row statuses that void a ledger receipt (reversed, rejected, failed, cancelled).
 * A posted ledger row is otherwise a valid receipt. There is no reversal flow today;
 * this filter is defensive.
 */
const INVALID_RECEIPT_SOURCE_STATUSES = ['reversed', 'rejected', 'failed', 'cancelled'];

const PAYMENT_TYPE = Object.freeze({
  PART_PAYMENT: 'Part Payment',
  CLOSURE: 'Closure',
});

const TIMING_VS_DUE = Object.freeze({
  BEFORE: 'Before due date',
  ON: 'On due date',
  AFTER: 'After due date',
});

/** Open-loan ageing buckets for Collection Efficiency (60 DPD stays in 31-60; 60+ is DPD > 60). */
const CE_AGEING_BUCKETS = Object.freeze([
  { label: 'Not Due / Current', min: 0, max: 0 },
  { label: '1-7 DPD', min: 1, max: 7 },
  { label: '8-30 DPD', min: 8, max: 30 },
  { label: '31-60 DPD', min: 31, max: 60 },
  { label: '60+ DPD', min: 61, max: Infinity },
]);

const PAYMENT_DATA_CHECK_CODES = Object.freeze({
  MISSING_LOAN_ACCOUNT: 'Missing Loan A/C',
  INVALID_LOAN: 'Payment is not mapped to a valid loan',
  MISSING_PAYMENT_DATE: 'Missing Payment Date',
  INVALID_PAYMENT_DATE: 'Invalid Payment Date',
  MISSING_AMOUNT: 'Missing Amount',
  NON_POSITIVE_AMOUNT: 'Amount <= 0',
  DUPLICATE_REFERENCE: 'Duplicate UTR / Reference',
  PAYMENT_AFTER_CLOSURE: 'Payment after loan closure',
  INVALID_PAYMENT_STATUS: 'Invalid payment status',
});

const DATA_CHECK_CODES = Object.freeze({
  MISSING_CM_ID: 'Missing CM ID',
  MISSING_LOAN_ACCOUNT: 'Missing Loan A/C',
  MISSING_CUSTOMER: 'Missing Customer',
  MISSING_PAN: 'Missing PAN',
  INVALID_PAN: 'Invalid PAN',
  MISSING_DISBURSAL_DATE: 'Missing Disbursal Date',
  MISSING_DUE_DATE: 'Missing Due Date',
  INVALID_LOAN_AMOUNT: 'Invalid Loan Amount',
  INVALID_REPAYMENT_AMOUNT: 'Invalid Repayment Amount',
  INVALID_TENURE: 'Invalid Tenure',
  INVALID_ROI: 'Invalid ROI',
  DUPLICATE_LAN: 'Duplicate LAN',
  PAYMENT_MAPPING_ERROR: 'Payment Mapping Error',
  INVALID_PAYMENT_AMOUNT: 'Invalid Payment Amount',
  NEGATIVE_OUTSTANDING: 'Negative Outstanding',
  SYSTEM_STATUS_MISMATCH: 'System Status Mismatch',
  UNEXPLAINED_WAIVER: 'Unexplained Waiver',
});

module.exports = {
  LOAN_BOOK_APPLICATION_STATUSES,
  LOAN_BOOK_APPLICATION_STATUSES_SQL,
  SYSTEM_CLOSED_STATUSES,
  LOAN_STATUS,
  CLOSURE_TYPE,
  LOAN_TYPE,
  DPD_BUCKETS,
  DPD_BUCKET_CLOSED,
  DPD_BUCKET_CURRENT,
  ALL_DPD_BUCKETS,
  DATA_CHECK_OK,
  DATA_CHECK_ERROR,
  DATA_CHECK_CODES,
  INVALID_RECEIPT_SOURCE_STATUSES,
  PAYMENT_TYPE,
  TIMING_VS_DUE,
  CE_AGEING_BUCKETS,
  PAYMENT_DATA_CHECK_CODES,
};
