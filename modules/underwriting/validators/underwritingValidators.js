const { body, param } = require('express-validator');
const { errorResponse } = require('../../../utils/common/helpers');
const { validationResult } = require('express-validator');

function handleValidation(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return errorResponse(res, 'Validation failed', 400, errors.array());
  return next();
}

const createRuleSetValidator = [
  body('code').matches(/^[A-Z0-9_]+$/).isLength({ min: 3, max: 64 }),
  body('name').isString().isLength({ min: 3, max: 128 }),
  body('product_code').optional().isString().isLength({ max: 64 }),
  body('band_cutoffs').isObject(),
  body('notes').optional({ nullable: true }).isString().isLength({ max: 512 }),
  handleValidation,
];

const updateRuleSetValidator = [
  param('id').isInt({ min: 1 }),
  body('name').optional().isString().isLength({ min: 3, max: 128 }),
  body('product_code').optional().isString().isLength({ max: 64 }),
  body('band_cutoffs').optional().isObject(),
  body('notes').optional({ nullable: true }).isString().isLength({ max: 512 }),
  handleValidation,
];

const ruleValidator = [
  param('id').isInt({ min: 1 }),
  body('stage').isIn(['knockout', 'score', 'refer']),
  body('code').matches(/^[A-Z0-9_]+$/),
  body('logic_json').isObject(),
  body('points').optional({ nullable: true }).isInt(),
  body('reason_code').optional({ nullable: true }).isString().isLength({ max: 64 }),
  body('priority').optional().isInt({ min: 0, max: 10000 }),
  handleValidation,
];

const promoteValidator = [
  param('id').isInt({ min: 1 }),
  body('to').isIn(['SHADOW', 'ACTIVE']),
  handleValidation,
];

const idValidator = [
  param('id').isInt({ min: 1 }),
  handleValidation,
];

const ruleIdValidator = [
  param('id').isInt({ min: 1 }),
  param('ruleId').isInt({ min: 1 }),
  handleValidation,
];

module.exports = {
  createRuleSetValidator,
  updateRuleSetValidator,
  ruleValidator,
  promoteValidator,
  idValidator,
  ruleIdValidator,
};
