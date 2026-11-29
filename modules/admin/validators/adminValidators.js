const { body, param, query, validationResult } = require('express-validator');
const { errorResponse } = require('../../../utils/common/helpers');

const handleValidation = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return errorResponse(res, 'Validation failed', 400, errors.array());
  }
  next();
};

const adminRegisterWithPasswordValidator = [
  body('email')
    .trim()
    .notEmpty().withMessage('Email is required')
    .isEmail().withMessage('Invalid email'),
  body('password')
    .trim()
    .notEmpty().withMessage('Password is required')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
    .withMessage('Password must contain uppercase, lowercase, number and special character'),
  body('fullName')
    .trim()
    .notEmpty().withMessage('Full name is required')
    .isLength({ min: 2 }).withMessage('Name must be at least 2 characters'),
  body('mobile')
    .trim()
    .notEmpty().withMessage('Mobile is required')
    .matches(/^[6-9]\d{9}$/).withMessage('Invalid mobile number'),
  handleValidation
];

const adminLoginWithPasswordValidator = [
  body('email')
    .trim()
    .notEmpty().withMessage('Email or username is required')
    .custom((value) => {
      if (value.includes('@')) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(value)) throw new Error('Invalid email address');
      } else if (value.length < 3) {
        throw new Error('Username must be at least 3 characters');
      }
      return true;
    }),
  body('password')
    .trim()
    .notEmpty().withMessage('Password is required'),
  handleValidation
];

const changePasswordValidator = [
  body('currentPassword')
    .trim()
    .notEmpty().withMessage('Current password is required'),
  body('newPassword')
    .trim()
    .notEmpty().withMessage('New password is required')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
    .withMessage('Password must contain uppercase, lowercase, number and special character'),
  handleValidation
];

const setPasswordValidator = [
  body('newPassword')
    .trim()
    .notEmpty().withMessage('New password is required')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
    .withMessage('Password must contain uppercase, lowercase, number and special character'),
  handleValidation
];

const updateUserStatusValidator = [
  param('userId')
    .notEmpty().withMessage('User ID is required')
    .isInt().withMessage('Invalid user ID'),
  body('status')
    .trim()
    .notEmpty().withMessage('Status is required')
    .isIn(['active', 'inactive', 'blocked', 'pending']).withMessage('Invalid status'),
  handleValidation
];

const updateLoanStatusValidator = [
  param('applicationId')
    .notEmpty().withMessage('Application ID is required')
    .isInt().withMessage('Invalid application ID'),
  body('status')
    .trim()
    .notEmpty().withMessage('Status is required')
    .isIn([
      'draft', 'submitted',
      'under_review', 'pending_eligibility', 'pending_pd', 'recommended',
      'approved', 'offer_sent', 'offer_accepted',
      'rejected',
      'video_declaration_pending', 'video_declaration_submitted', 'video_declaration_rejected',
      'esign_pending', 'esign_completed', 'mandate_pending', 'payment_pending',
      'disbursed', 'closed', 'defaulted'
    ])
    .withMessage('Invalid status'),
  body('rejectionReason')
    .optional()
    .trim()
    .custom((value, { req }) => {
      if (req.body.status === 'rejected') {
        const reason = String(value || '').trim();
        if (!reason) {
          throw new Error('Rejection reason is required');
        }
        const { isValidRejectionReason } = require('../../../config/rejectionReasons');
        if (!isValidRejectionReason(reason)) {
          throw new Error('Please select at least one valid rejection reason');
        }
      }
      return true;
    }),
  body('approvedAmount')
    .optional({ values: 'falsy' })
    .isFloat({ min: 0 }).withMessage('Invalid amount'),
  handleValidation
];

const paginationValidator = [
  query('page')
    .optional()
    .isInt({ min: 1 }).withMessage('Page must be positive integer'),
  query('limit')
    .optional()
    .isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  handleValidation
];

const uploadSalarySlipValidator = [
  param('applicationId')
    .notEmpty().withMessage('Application ID is required')
    .isInt().withMessage('Invalid application ID'),
  body('userId')
    .notEmpty().withMessage('User ID is required')
    .isInt().withMessage('Invalid user ID'),
  body('fileUrl')
    .optional()
    .isURL().withMessage('Invalid file URL'),
  (req, res, next) => {
    if (!req.file && !req.body.fileUrl) {
      return errorResponse(res, 'File or File URL is required', 400);
    }
    next();
  },
  handleValidation
];

const uploadEsignDocumentValidator = [
  param('applicationId')
    .notEmpty().withMessage('Application ID is required')
    .isInt().withMessage('Invalid application ID'),
  body('docType')
    .notEmpty().withMessage('Document type is required')
    .isIn(['agreement', 'loan_agreement', 'sanction_letter']).withMessage('Invalid document type'),
  body('fileUrl')
    .optional()
    .isURL().withMessage('Invalid file URL'),
  (req, res, next) => {
    if (!req.file && !req.body.fileUrl) {
      return errorResponse(res, 'File or File URL is required', 400);
    }
    next();
  },
  handleValidation
];

const uploadBankStatementValidator = [
  param('applicationId')
    .notEmpty().withMessage('Application ID is required')
    .isInt().withMessage('Invalid application ID'),
  body('userId')
    .notEmpty().withMessage('User ID is required')
    .isInt().withMessage('Invalid user ID'),
  body('fileUrl')
    .optional()
    .isURL().withMessage('Invalid file URL'),
  (req, res, next) => {
    if (!req.file && !req.body.fileUrl) {
      return errorResponse(res, 'File or File URL is required', 400);
    }
    next();
  },
  handleValidation
];

const updateSalaryDateValidator = [
  param('userId')
    .notEmpty().withMessage('User ID is required')
    .isInt().withMessage('Invalid user ID'),
  body('nextSalaryDate')
    .notEmpty().withMessage('Next salary date is required')
    .isISO8601().withMessage('Invalid date format (YYYY-MM-DD expected)'),
  handleValidation
];

const updateRepaymentDueDateValidator = [
  param('repaymentId')
    .notEmpty().withMessage('Repayment ID is required')
    .isInt().withMessage('Invalid repayment ID'),
  body('dueDate')
    .notEmpty().withMessage('Due date is required')
    .isISO8601().withMessage('Invalid date format (YYYY-MM-DD expected)'),
  handleValidation
];

const overrideRepaymentStatusValidator = [
  param('repaymentId')
    .notEmpty().withMessage('Repayment ID is required')
    .isInt().withMessage('Invalid repayment ID'),
  body('status')
    .notEmpty().withMessage('Status is required')
    .isIn(['pending', 'under_review', 'paid', 'rejected']).withMessage('Invalid status'),
  handleValidation
];

const updateUPIValidator = [
  param('applicationId')
    .notEmpty().withMessage('Application ID is required')
    .isInt().withMessage('Invalid application ID'),
  body('upiId')
    .trim()
    .notEmpty().withMessage('UPI ID is required')
    .isLength({ min: 5, max: 100 }).withMessage('Invalid UPI ID length'),
  handleValidation
];

const updateDisbursalBankValidator = [
  param('applicationId')
    .notEmpty().withMessage('Application ID is required')
    .isInt().withMessage('Invalid application ID'),
  body('ifsc_code')
    .optional({ checkFalsy: true })
    .trim()
    .toUpperCase()
    .matches(/^[A-Z]{4}0[A-Z0-9]{6}$/).withMessage('Invalid IFSC code format'),
  body('account_number')
    .optional({ checkFalsy: true })
    .trim()
    .matches(/^\d{9,18}$/).withMessage('Account number must be 9–18 digits'),
  body().custom((value) => {
    if (!value?.ifsc_code && !value?.account_number) {
      throw new Error('Provide IFSC and/or account number to update');
    }
    return true;
  }),
  handleValidation
];

const eligibilityExceptionsValidator = [
  query('from')
    .optional()
    .isISO8601()
    .withMessage('from must be a valid ISO date (YYYY-MM-DD)'),
  query('to')
    .optional()
    .isISO8601()
    .withMessage('to must be a valid ISO date (YYYY-MM-DD)'),
  query('page')
    .optional()
    .isInt({ min: 1 })
    .withMessage('Page must be positive integer'),
  query('limit')
    .optional()
    .isInt({ min: 1, max: 100 })
    .withMessage('Limit must be between 1 and 100'),
  handleValidation,
];

module.exports = {
  adminRegisterWithPasswordValidator,
  adminLoginWithPasswordValidator,
  changePasswordValidator,
  setPasswordValidator,
  updateUserStatusValidator,
  updateLoanStatusValidator,
  paginationValidator,
  uploadSalarySlipValidator,
  uploadEsignDocumentValidator,
  uploadBankStatementValidator,
  updateSalaryDateValidator,
  updateRepaymentDueDateValidator,
  overrideRepaymentStatusValidator,
  updateUPIValidator,
  updateDisbursalBankValidator,
  eligibilityExceptionsValidator,
};