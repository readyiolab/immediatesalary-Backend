const { body, validationResult } = require('express-validator');
const { errorResponse } = require('../../../utils/common/helpers');

const handleValidation = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return errorResponse(res, 'Validation failed', 400, errors.array());
  }
  next();
};

const exceptionValidator = [
  body('override_amount')
    .notEmpty()
    .withMessage('override_amount is required')
    .isFloat({ gt: 0 })
    .withMessage('override_amount must be a positive number'),
  body('justification')
    .trim()
    .notEmpty()
    .withMessage('justification is required')
    .isLength({ min: 20 })
    .withMessage('Justification must be at least 20 characters'),
  handleValidation,
];

module.exports = {
  exceptionValidator,
  handleValidation,
};
