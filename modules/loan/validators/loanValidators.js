const { body, query, validationResult } = require('express-validator');
const { errorResponse } = require('../../../utils/common/helpers');

// Handle validation errors
const handleValidation = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return errorResponse(res, 'Validation failed', 400, errors.array());
  }
  next();
};

// ==========================================
// ELIGIBILITY VALIDATORS
// ==========================================
const eligibilityValidator = [
  body('fullName')
    .trim()
    .notEmpty().withMessage('Full name is required')
    .isLength({ min: 2, max: 150 }).withMessage('Full name must be between 2 and 150 characters'),
  body('pancard')
    .trim()
    .notEmpty().withMessage('PAN card is required')
    .toUpperCase()
    .matches(/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/).withMessage('Invalid PAN card format'),
  body('dob')
    .notEmpty().withMessage('Date of birth is required')
    .isISO8601({ strict: true }).withMessage('Invalid date format')
    .custom((value) => {
      const birth = new Date(`${value}T00:00:00`);
      if (Number.isNaN(birth.getTime())) throw new Error('Invalid date format');
      const today = new Date();
      let age = today.getFullYear() - birth.getFullYear();
      const monthDiff = today.getMonth() - birth.getMonth();
      if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) age -= 1;
      if (age < 18 || age > 60) throw new Error('Age must be between 18 and 60 years');
      return true;
    }),
  body('gender')
    .trim()
    .notEmpty().withMessage('Gender is required')
    .isIn(['male', 'female', 'other']).withMessage('Invalid gender'),
  body('personalEmail')
    .trim()
    .notEmpty().withMessage('Personal email is required')
    .isEmail().withMessage('Invalid email address'),
  body('mobile')
    .trim()
    .notEmpty().withMessage('Mobile number is required')
    .matches(/^[6-9][0-9]{9}$/).withMessage('Enter a valid 10-digit Indian mobile number'),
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
  body('companyType')
    .trim()
    .notEmpty().withMessage('Company type is required')
    .isIn(['Private Limited', 'Public Limited', 'Government', 'PSU', 'MNC', 'Startup'])
    .withMessage('Invalid company type'),
  body('currentJobJoiningDate')
    .notEmpty().withMessage('Current job joining date is required')
    .isISO8601({ strict: true }).withMessage('Invalid current job joining date format')
    .custom((value) => {
      if (value > new Date().toISOString().split('T')[0]) {
        throw new Error('Current job joining date cannot be in the future');
      }
      return true;
    }),
  body('workExperienceStartDate')
    .optional({ values: 'falsy' })
    .isISO8601({ strict: true }).withMessage('Invalid work experience start date format'),
  body('totalWorkExperienceMonths')
    .notEmpty().withMessage('Total work experience is required')
    .isInt({ min: 0, max: 600 }).withMessage('Work experience must be between 0 and 50 years'),
  body('workExpYears')
    .notEmpty().withMessage('Work experience years are required')
    .isInt({ min: 0, max: 50 }).withMessage('Years must be between 0 and 50'),
  body('workExpMonths')
    .notEmpty().withMessage('Work experience months are required')
    .isInt({ min: 0, max: 11 }).withMessage('Months must be between 0 and 11'),
  body('nextSalaryDate')
    .notEmpty().withMessage('Next salary date is required')
    .isISO8601({ strict: true }).withMessage('Invalid next salary date format')
    .custom((value) => {
      const today = new Date();
      const todayString = today.toISOString().split('T')[0];
      const maxDate = new Date(today.getTime() + 45 * 24 * 60 * 60 * 1000)
        .toISOString()
        .split('T')[0];
      if (value < todayString || value > maxDate) {
        throw new Error('Next salary date must be within the next 45 days');
      }
      return true;
    }),
  body('netMonthlyIncome')
    .notEmpty().withMessage('Net monthly income is required')
    .isFloat({ min: 1000 }).withMessage('Minimum monthly income should be ₹1000'),
  body('pincode')
    .trim()
    .notEmpty().withMessage('Pincode is required')
    .matches(/^[1-9][0-9]{5}$/).withMessage('Invalid pincode'),
  body('city')
    .trim()
    .notEmpty().withMessage('City is required')
    .isLength({ max: 100 }).withMessage('City is too long'),
  body('state')
    .trim()
    .notEmpty().withMessage('State is required')
    .isLength({ max: 100 }).withMessage('State is too long'),
  body('currentAddress')
    .trim()
    .notEmpty().withMessage('Full address is required')
    .isLength({ min: 5, max: 500 }).withMessage('Full address must be between 5 and 500 characters'),
  body('applicationId')
    .optional({ values: 'falsy' })
    .isInt({ min: 1 }).withMessage('Invalid application'),
  handleValidation
];

// ==========================================
// LOAN APPLICATION VALIDATORS
// ==========================================
const loanOfferValidator = [
  body('purpose')
    .trim()
    .notEmpty().withMessage('Purpose is required')
    .isIn([
      'travel', 'medical', 'academics', 'obligations', 'festival', 'purchase', 'emergency', 'other', // Legacy
      'personal', 'education', 'wedding', 'home_renovation', 'debt_consolidation', 'business' // Frontend New
    ])
    .withMessage('Invalid loan purpose'),
  body('principalAmount')
    .notEmpty().withMessage('Principal amount is required')
    .isFloat({ min: 1000, max: 50000 }).withMessage('Amount must be between 1000 and 50000'),
  body('tenureDays')
    .notEmpty().withMessage('Tenure is required')
    .isInt({ min: 7, max: 45 }).withMessage('Tenure must be between 7 and 45 days'),
  handleValidation
];

// ==========================================
// PAGINATION VALIDATOR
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

module.exports = {
  eligibilityValidator,
  loanOfferValidator,
  paginationValidator
};
