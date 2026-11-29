const { body, param, query, validationResult } = require('express-validator');
const { errorResponse } = require('../utils/common/helpers');

// Handle validation errors
const handleValidation = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return errorResponse(res, 'Validation failed', 400, errors.array());
  }
  next();
};

// ==========================================
// AUTH VALIDATORS
// ==========================================
const registerValidator = [
  body('mobile')
    .trim()
    .notEmpty().withMessage('Mobile number is required')
    .matches(/^[6-9]\d{9}$/).withMessage('Invalid mobile number'),
  body('email')
    .optional()
    .trim()
    .isEmail().withMessage('Invalid email address'),
  handleValidation
];

const loginValidator = [
  body('mobile')
    .trim()
    .notEmpty().withMessage('Mobile number is required')
    .matches(/^[6-9]\d{9}$/).withMessage('Invalid mobile number'),
  handleValidation
];

const verifyOTPValidator = [
  body('mobile')
    .optional()
    .trim()
    .matches(/^[6-9]\d{9}$/).withMessage('Invalid mobile number'),
  body('email')
    .optional()
    .trim()
    .isEmail().withMessage('Invalid email address'),
  body('otp')
    .trim()
    .notEmpty().withMessage('OTP is required')
    .isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits'),
  handleValidation
];

const setup2FAValidator = [
  body('enable')
    .isBoolean().withMessage('Enable must be true or false'),
  handleValidation
];

const verify2FAValidator = [
  body('token')
    .trim()
    .notEmpty().withMessage('2FA token is required')
    .isLength({ min: 6, max: 6 }).withMessage('Token must be 6 digits'),
  handleValidation
];

// ==========================================
// ELIGIBILITY VALIDATORS
// ==========================================
const eligibilityValidator = [
  body('pancard')
    .trim()
    .notEmpty().withMessage('PAN card is required')
    .toUpperCase()
    .matches(/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/).withMessage('Invalid PAN card format'),
  body('dob')
    .notEmpty().withMessage('Date of birth is required')
    .isDate().withMessage('Invalid date format'),
  body('gender')
    .trim()
    .notEmpty().withMessage('Gender is required')
    .isIn(['male', 'female', 'other']).withMessage('Invalid gender'),
  body('personalEmail')
    .trim()
    .notEmpty().withMessage('Personal email is required')
    .isEmail().withMessage('Invalid email address'),
  body('employmentType')
    .trim()
    .notEmpty().withMessage('Employment type is required')
    .toLowerCase()
    .isIn(['salaried'])
    .withMessage('Invalid employment type'),
  body('companyName')
    .trim()
    .notEmpty().withMessage('Company name is required')
    .isLength({ min: 2 }).withMessage('Company name too short'),
  body('nextSalaryDate')
    .notEmpty().withMessage('Next salary date is required')
    .isDate().withMessage('Invalid date format'),
  body('netMonthlyIncome')
    .notEmpty().withMessage('Net monthly income is required')
    .isFloat({ min: 1000 }).withMessage('Minimum monthly income should be ₹1000'),
  body('pincode')
    .trim()
    .notEmpty().withMessage('Pincode is required')
    .matches(/^[1-9][0-9]{5}$/).withMessage('Invalid pincode'),
  handleValidation
];

// ==========================================
// LOAN APPLICATION VALIDATORS
// ==========================================
const loanOfferValidator = [
  body('purpose')
    .trim()
    .notEmpty().withMessage('Purpose is required')
    .isIn(['travel', 'medical', 'academics', 'obligations', 'festival', 'purchase', 'emergency', 'other'])
    .withMessage('Invalid loan purpose'),
  body('principalAmount')
    .notEmpty().withMessage('Principal amount is required')
    .isFloat({ min: 1000, max: 50000 }).withMessage('Amount must be between 1000 and 50000'),
  body('tenureDays')
    .notEmpty().withMessage('Tenure is required')
    .isInt({ min: 7, max: 30 }).withMessage('Tenure must be between 7 and 30 days'),
  handleValidation
];

// ==========================================
// RESIDENCE PROOF VALIDATORS
// ==========================================
const residenceProofValidator = [
  body('documentType')
    .trim()
    .notEmpty().withMessage('Document type is required')
    .isIn(['electricity_bill', 'gas_bill', 'water_bill', 'landline_bill', 'broadband_bill', 
           'credit_card_statement', 'rent_agreement', 'passport', 'voter_id', 'driving_license'])
    .withMessage('Invalid document type'),
  body('documentPassword')
    .optional()
    .trim(),
  handleValidation
];

// ==========================================
// REFERENCE VALIDATORS
// ==========================================
const referenceValidator = [
  body('referenceType')
    .trim()
    .notEmpty().withMessage('Reference type is required')
    .isIn(['family', 'friend', 'colleague', 'other']).withMessage('Invalid reference type'),
  body('referenceName')
    .trim()
    .notEmpty().withMessage('Reference name is required')
    .isLength({ min: 2 }).withMessage('Name too short'),
  body('referenceMobile')
    .trim()
    .notEmpty().withMessage('Reference mobile is required')
    .matches(/^[6-9]\d{9}$/).withMessage('Invalid mobile number'),
  body('referenceEmail')
    .optional()
    .trim()
    .isEmail().withMessage('Invalid email address'),
  body('relationship')
    .optional()
    .trim(),
  handleValidation
];

// ==========================================
// BANK DETAILS VALIDATORS
// ==========================================
const bankDetailsValidator = [
  body('accountHolderName')
    .trim()
    .notEmpty().withMessage('Account holder name is required')
    .isLength({ min: 2 }).withMessage('Name too short'),
  body('accountNumber')
    .trim()
    .notEmpty().withMessage('Account number is required')
    .matches(/^\d{6,18}$/).withMessage('Account number must be 6–18 digits (length varies by bank)'),
  body('confirmAccountNumber')
    .trim()
    .notEmpty().withMessage('Confirm account number is required')
    .custom((value, { req }) => {
      if (value !== req.body.accountNumber) {
        throw new Error('Account numbers do not match');
      }
      return true;
    }),
  body('ifscCode')
    .trim()
    .notEmpty().withMessage('IFSC code is required')
    .toUpperCase()
    .matches(/^[A-Z]{4}0[A-Z0-9]{6}$/).withMessage('Invalid IFSC code'),
  body('accountType')
    .optional()
    .trim()
    .isIn(['savings', 'current']).withMessage('Invalid account type'),
  handleValidation
];

// ==========================================
// ADMIN VALIDATORS
// ==========================================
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
    .isIn(['under_review', 'approved', 'rejected', 'disbursed', 'closed', 'defaulted'])
    .withMessage('Invalid status'),
  body('rejectionReason')
    .optional()
    .trim(),
  body('approvedAmount')
    .optional({ values: 'falsy' })
    .isFloat({ min: 0 }).withMessage('Invalid amount'),
  handleValidation
];

// ==========================================
// COMMON VALIDATORS
// ==========================================
const paginationValidator = [
  query('page')
    .optional()
    .isInt({ min: 1 }).withMessage('Page must be positive integer'),
  query('limit')
    .optional()
    .isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  handleValidation
];

const idParamValidator = [
  param('id')
    .notEmpty().withMessage('ID is required')
    .isInt().withMessage('Invalid ID'),
  handleValidation
];

module.exports = {
  handleValidation,
  registerValidator,
  loginValidator,
  verifyOTPValidator,
  setup2FAValidator,
  verify2FAValidator,
  eligibilityValidator,
  loanOfferValidator,
  residenceProofValidator,
  referenceValidator,
  bankDetailsValidator,
  updateUserStatusValidator,
  updateLoanStatusValidator,
  paginationValidator,
  idParamValidator
};
