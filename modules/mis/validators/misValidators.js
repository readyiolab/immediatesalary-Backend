const { query, param, body, validationResult } = require('express-validator');
const { errorResponse } = require('../../../utils/common/helpers');
const { LOAN_STATUS, CLOSURE_TYPE, LOAN_TYPE, ALL_DPD_BUCKETS, PAYMENT_TYPE, TIMING_VS_DUE } = require('../config/loanBookConstants');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const handleValidation = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return errorResponse(res, 'Validation failed', 400, errors.array());
  }
  next();
};

const isoDate = (field) =>
  query(field)
    .optional({ values: 'falsy' })
    .matches(DATE_RE)
    .withMessage(`${field} must be YYYY-MM-DD`)
    .bail()
    .custom((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)))
    .withMessage(`${field} is not a valid date`);

const month = (field) =>
  query(field).optional({ values: 'falsy' }).matches(MONTH_RE).withMessage(`${field} must be YYYY-MM`);

const oneOf = (field, values) =>
  query(field)
    .optional({ values: 'falsy' })
    .custom((v) => values.some((x) => x.toLowerCase() === String(v).toLowerCase()))
    .withMessage(`${field} must be one of: ${values.join(', ')}`);

const loanBookFilterValidators = [
  isoDate('as_on_date'),
  isoDate('from_date'),
  isoDate('to_date'),
  month('disb_month'),
  month('due_month'),
  oneOf('status', Object.values(LOAN_STATUS)),
  oneOf('closure_type', Object.values(CLOSURE_TYPE)),
  oneOf('loan_type', Object.values(LOAN_TYPE)),
  oneOf('dpd_bucket', ALL_DPD_BUCKETS),
  query('loan_cycle').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('loan_cycle must be a positive integer'),
  query('cm_id').optional().isString().isLength({ max: 32 }),
  query('loan_account').optional().isString().isLength({ max: 32 }),
  query('lead_source').optional().isString().isLength({ max: 255 }),
  query('state').optional().isString().isLength({ max: 100 }),
  query('city').optional().isString().isLength({ max: 100 }),
];

const listValidators = [
  ...loanBookFilterValidators,
  query('page').optional().isInt({ min: 1 }).withMessage('page must be >= 1'),
  query('limit').optional().isInt({ min: 1, max: 500 }).withMessage('limit must be between 1 and 500'),
  handleValidation,
];

const filterValidators = [...loanBookFilterValidators, handleValidation];

const monthlyValidators = [
  ...loanBookFilterValidators,
  query('year').optional({ values: 'falsy' }).isInt({ min: 2000, max: 2100 }).withMessage('year must be a 4-digit year'),
  query('month').optional({ values: 'falsy' }).isInt({ min: 1, max: 12 }).withMessage('month must be 1-12'),
  handleValidation,
];

const exportValidators = [
  ...loanBookFilterValidators,
  query('format').optional().isIn(['csv', 'xlsx']).withMessage('format must be csv or xlsx'),
  handleValidation,
];

const detailValidators = [
  isoDate('as_on_date'),
  param('loanId').isString().trim().notEmpty().isLength({ max: 32 }),
  handleValidation,
];

const lenderLoanNumberValidators = [
  param('loanId').isString().trim().notEmpty().isLength({ max: 32 }),
  body('lenderLoanNumber').optional({ values: 'null' }).isString().isLength({ max: 64 }),
  handleValidation,
];

const lenderLoanNumberBulkValidators = [
  body('items').isArray({ min: 1, max: 1000 }).withMessage('items must be an array of 1-1000 entries'),
  body('items.*.loanAccountNumber').isString().trim().notEmpty().isLength({ max: 32 }),
  body('items.*.lenderLoanNumber').optional({ values: 'null' }).isString().isLength({ max: 64 }),
  handleValidation,
];

const paymentsLedgerValidators = [
  isoDate('as_on_date'),
  isoDate('from_date'),
  isoDate('to_date'),
  isoDate('payment_date'),
  month('payment_month'),
  oneOf('payment_type', Object.values(PAYMENT_TYPE)),
  oneOf('timing_vs_due', Object.values(TIMING_VS_DUE)),
  query('loan_account').optional().isString().isLength({ max: 32 }),
  query('cm_id').optional().isString().isLength({ max: 32 }),
  query('customer_name').optional().isString().isLength({ max: 255 }),
  query('utr_ref_no').optional().isString().isLength({ max: 128 }),
  query('include_invalid').optional().isIn(['0', '1', 'true', 'false']).withMessage('include_invalid must be 0 or 1'),
  query('page').optional().isInt({ min: 1 }).withMessage('page must be >= 1'),
  query('limit').optional().isInt({ min: 1, max: 500 }).withMessage('limit must be between 1 and 500'),
  handleValidation,
];

const paymentsLedgerFilterValidators = paymentsLedgerValidators.slice(0, -3).concat(handleValidation);

const collectionEfficiencyValidators = [
  isoDate('as_on_date'),
  month('from_due_month'),
  month('to_due_month'),
  month('from_disb_month'),
  month('to_disb_month'),
  month('from_payment_month'),
  month('to_payment_month'),
  oneOf('loan_type', Object.values(LOAN_TYPE)),
  oneOf('cibil_band', ['No score (code)', 'No score', 'Below 550', '550-649', '650+']),
  oneOf('ticket_band', ['Up to 10k', '10k-20k', '20k-30k', 'Above 30k']),
  query('state').optional({ values: 'falsy' }).isString().isLength({ max: 100 }),
  query('loan_account').optional({ values: 'falsy' }).isString().isLength({ max: 32 }),
  query('cm_id').optional({ values: 'falsy' }).isString().isLength({ max: 32 }),
  handleValidation,
];

const asOnValidators = [isoDate('as_on_date'), handleValidation];

const paymentsExportValidators = [
  ...paymentsLedgerValidators.slice(0, -1),
  query('format').optional().isIn(['csv', 'xlsx']).withMessage('format must be csv or xlsx'),
  handleValidation,
];

const collectionEfficiencyExportValidators = [
  ...collectionEfficiencyValidators.slice(0, -1),
  query('format').optional().isIn(['csv', 'xlsx']).withMessage('format must be csv or xlsx'),
  handleValidation,
];

const dashboardValidators = [
  isoDate('as_on_date'),
  isoDate('from_date'),
  isoDate('to_date'),
  oneOf('preset', ['today', 'tomorrow', 'this_week', 'this_month', 'overdue', 'next_7', 'next_15', 'next_30', 'custom']),
  oneOf('status', ['upcoming', 'due_today', 'paid', 'partially_paid', 'overdue', 'defaulted']),
  oneOf('loan_type', Object.values(LOAN_TYPE)),
  oneOf('tenure_band', ['up-to-30', '31-60', '61-90', '91-plus']),
  oneOf('dpd_bucket', ['1-30', '31-60', '61-90', '90+']),
  oneOf('timing', ['before', 'on', 'after']),
  oneOf('grain', ['day', 'week', 'month', 'quarter']),
  oneOf('horizon_days', ['7', '15', '30']),
  oneOf('sort', ['customerName', 'loanAccount', 'dueDate', 'emiAmount', 'status', 'dpd', 'outstanding', 'overdueAmount', 'agentName']),
  oneOf('sort_dir', ['asc', 'desc']),
  query('search').optional({ values: 'falsy' }).isString().isLength({ max: 100 }),
  query('state').optional({ values: 'falsy' }).isString().isLength({ max: 100 }),
  query('agent_id').optional({ values: 'falsy' }).isInt({ min: 1 }),
  query('payment_mode').optional({ values: 'falsy' }).isString().isLength({ max: 50 }),
  query('outstanding_min').optional({ values: 'falsy' }).isFloat({ min: 0 }),
  query('outstanding_max').optional({ values: 'falsy' }).isFloat({ min: 0 }),
  query('overdue_min').optional({ values: 'falsy' }).isFloat({ min: 0 }),
  query('overdue_max').optional({ values: 'falsy' }).isFloat({ min: 0 }),
  query('page').optional().isInt({ min: 1 }).withMessage('page must be >= 1'),
  query('page_size').optional().isInt({ min: 1, max: 50 }).withMessage('page_size must be between 1 and 50'),
  handleValidation,
];

const dashboardExportValidators = [
  ...dashboardValidators.slice(0, -1),
  query('format').optional().isIn(['csv', 'xlsx']).withMessage('format must be csv or xlsx'),
  handleValidation,
];

module.exports = {
  handleValidation,
  listValidators,
  filterValidators,
  monthlyValidators,
  exportValidators,
  detailValidators,
  lenderLoanNumberValidators,
  lenderLoanNumberBulkValidators,
  paymentsLedgerValidators,
  paymentsLedgerFilterValidators,
  collectionEfficiencyValidators,
  asOnValidators,
  paymentsExportValidators,
  collectionEfficiencyExportValidators,
  dashboardValidators,
  dashboardExportValidators,
};
