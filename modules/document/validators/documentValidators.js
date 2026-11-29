const { body, validationResult, oneOf } = require('express-validator');
const { errorResponse } = require('../../../utils/common/helpers');

const handleValidation = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return errorResponse(res, 'Validation failed', 400, errors.array());
  }
  next();
};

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

const referenceValidator = [
  oneOf([
    // Schema 1: Single Reference (Legacy)
    [
      body('relationship')
        .trim()
        .notEmpty().withMessage('Please select your relationship with the reference')
        .isIn(['family', 'friend', 'colleague', 'other', 'Brother', 'Sister', 'Father', 'Mother', 'Friend', 'Colleague', 'parent', 'spouse', 'sibling', 'relative'])
        .withMessage('Please select a valid relationship type'),
      body('name').trim().notEmpty().withMessage('Please enter reference name').isLength({ min: 2 }).withMessage('Name must be at least 2 characters'),
      body('mobile').trim().notEmpty().withMessage('Please enter reference mobile number').matches(/^[6-9]\d{9}$/).withMessage('Please enter a valid 10-digit mobile number starting with 6-9')
    ],
    // Schema 2: Dual References (New)
    [
      body('ref1_relationship')
        .trim()
        .notEmpty().withMessage('Please select Reference 1 relationship')
        .isIn(['family', 'friend', 'colleague', 'other', 'Brother', 'Sister', 'Father', 'Mother', 'Friend', 'Colleague', 'parent', 'spouse', 'sibling', 'relative'])
        .withMessage('Please select a valid relationship for Reference 1'),
      body('ref1_name').trim().notEmpty().withMessage('Please enter Reference 1 name').isLength({ min: 2 }).withMessage('Reference 1 name must be at least 2 characters'),
      body('ref1_mobile').trim().notEmpty().withMessage('Please enter Reference 1 mobile').matches(/^[6-9]\d{9}$/).withMessage('Reference 1: Enter a valid 10-digit mobile number starting with 6-9'),

      body('ref2_relationship')
        .trim()
        .notEmpty().withMessage('Please select Reference 2 relationship')
        .isIn(['family', 'friend', 'colleague', 'other', 'Brother', 'Sister', 'Father', 'Mother', 'Friend', 'Colleague', 'parent', 'spouse', 'sibling', 'relative'])
        .withMessage('Please select a valid relationship for Reference 2'),
      body('ref2_name').trim().notEmpty().withMessage('Please enter Reference 2 name').isLength({ min: 2 }).withMessage('Reference 2 name must be at least 2 characters'),
      body('ref2_mobile').trim().notEmpty().withMessage('Please enter Reference 2 mobile').matches(/^[6-9]\d{9}$/).withMessage('Reference 2: Enter a valid 10-digit mobile number starting with 6-9')
    ]
  ], { message: "Please fill all reference details correctly. Ensure names are at least 2 characters and mobile numbers are valid 10-digit numbers starting with 6-9." }),
  handleValidation
];

const bankDetailsValidator = [
  body('accountHolderName')
    .trim()
    .notEmpty().withMessage('Please enter account holder name')
    .isLength({ min: 2 }).withMessage('Account holder name must be at least 2 characters'),
  body('accountNumber')
    .trim()
    .notEmpty().withMessage('Please enter your bank account number')
    .matches(/^\d{6,18}$/).withMessage('Account number must be 6–18 digits (length varies by bank). Remove spaces or special characters.'),
  body('confirmAccountNumber')
    .trim()
    .notEmpty().withMessage('Please confirm your account number')
    .custom((value, { req }) => {
      if (value !== req.body.accountNumber) {
        throw new Error('Account numbers do not match. Please re-enter carefully.');
      }
      return true;
    }),
  body('ifscCode')
    .trim()
    .notEmpty().withMessage('Please enter IFSC code')
    .toUpperCase()
    .matches(/^[A-Z]{4}0[A-Z0-9]{6}$/).withMessage('Invalid IFSC code. Format: 4 letters + 0 + 6 alphanumeric (e.g., HDFC0001234)'),
  body('accountType')
    .optional()
    .trim()
    .isIn(['savings', 'current']).withMessage('Please select Savings or Current account type'),
  body('upiId')
    .optional()
    .trim()
    .custom((value) => {
      if (!value) return true; // UPI is optional
      if (!/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$/.test(value)) {
        throw new Error('Invalid UPI ID format. Example: 9876543210@paytm or yourname@ybl');
      }
      if (value.length < 5 || value.length > 100) {
        throw new Error('UPI ID must be between 5-100 characters');
      }
      return true;
    }),
  handleValidation
];

module.exports = {
  residenceProofValidator,
  referenceValidator,
  bankDetailsValidator
};
