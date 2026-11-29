const { body, validationResult } = require('express-validator');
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
// AUTH VALIDATORS
// ==========================================
const registerValidator = [
  body('mobile')
    .optional({ checkFalsy: true })
    .trim()
    .matches(/^[6-9]\d{9}$/).withMessage('Invalid mobile number'),
  body('email')
    .optional({ checkFalsy: true })
    .trim()
    .isEmail().withMessage('Invalid email address'),
  body().custom((value, { req }) => {
    if (!req.body.mobile && !req.body.email) {
      throw new Error('Mobile number or Email is required');
    }
    return true;
  }),
  handleValidation
];

const loginValidator = [
  body('mobile')
    .optional({ checkFalsy: true })
    .trim()
    .matches(/^[6-9]\d{9}$/).withMessage('Invalid mobile number'),
  body('email')
    .optional({ checkFalsy: true })
    .trim()
    .isEmail().withMessage('Invalid email address'),
  body().custom((value, { req }) => {
    if (!req.body.mobile && !req.body.email) {
      throw new Error('Mobile number or Email is required');
    }
    return true;
  }),
  handleValidation
];

const verifyOTPValidator = [
  body('mobile')
    .optional({ checkFalsy: true })
    .trim()
    .matches(/^[6-9]\d{9}$/).withMessage('Invalid mobile number'),
  body('email')
    .optional({ checkFalsy: true })
    .trim()
    .isEmail().withMessage('Invalid email address'),
  body('otp')
    .trim()
    .notEmpty().withMessage('OTP is required')
    .isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits'),
  handleValidation
];

const verify2FAValidator = [
  body('token')
    .trim()
    .notEmpty().withMessage('2FA token is required')
    .isLength({ min: 6, max: 6 }).withMessage('Token must be 6 digits'),
  handleValidation
];

const sendMobileVerificationValidator = [
  body('mobile')
    .trim()
    .notEmpty().withMessage('Mobile number is required')
    .matches(/^[6-9]\d{9}$/).withMessage('Invalid mobile number'),
  handleValidation
];

const verifyMobileOTPValidator = [
  body('otp')
    .trim()
    .notEmpty().withMessage('OTP is required')
    .isLength({ min: 6, max: 6 }).withMessage('OTP must be 6 digits'),
  handleValidation
];

module.exports = {
  registerValidator,
  loginValidator,
  verifyOTPValidator,
  verify2FAValidator,
  sendMobileVerificationValidator,
  verifyMobileOTPValidator
};
