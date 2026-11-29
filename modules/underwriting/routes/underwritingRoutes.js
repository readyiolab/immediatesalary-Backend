const express = require('express');
const { authenticate, adminOnly } = require('../../../middleware/authMiddleware');
const { requirePermission } = require('../../../middleware/requirePermission');
const ruleSetController = require('../controllers/ruleSetController');
const {
  createRuleSetValidator,
  updateRuleSetValidator,
  ruleValidator,
  promoteValidator,
  idValidator,
  ruleIdValidator,
} = require('../validators/underwritingValidators');

const router = express.Router();

router.use(authenticate, adminOnly);

router.get('/rule-sets', requirePermission('risk.uw_rules', 'view'), ruleSetController.list);
router.post(
  '/rule-sets',
  requirePermission('risk.uw_rules', 'create'),
  createRuleSetValidator,
  ruleSetController.create
);
router.get('/rule-sets/:id', requirePermission('risk.uw_rules', 'view'), idValidator, ruleSetController.getOne);
router.put(
  '/rule-sets/:id',
  requirePermission('risk.uw_rules', 'edit'),
  updateRuleSetValidator,
  ruleSetController.update
);
router.delete(
  '/rule-sets/:id',
  requirePermission('risk.uw_rules', 'delete'),
  idValidator,
  ruleSetController.remove
);
router.post(
  '/rule-sets/:id/clone',
  requirePermission('risk.uw_rules', 'create'),
  idValidator,
  ruleSetController.clone
);
router.post(
  '/rule-sets/:id/promote',
  requirePermission('risk.uw_rules_approve', 'edit'),
  promoteValidator,
  ruleSetController.promote
);
router.post(
  '/rule-sets/:id/simulate',
  requirePermission('risk.uw_rules', 'create'),
  idValidator,
  ruleSetController.simulate
);
router.post(
  '/rule-sets/:id/rules',
  requirePermission('risk.uw_rules', 'create'),
  ruleValidator,
  ruleSetController.addRule
);
router.put(
  '/rule-sets/:id/rules/:ruleId',
  requirePermission('risk.uw_rules', 'edit'),
  ruleIdValidator,
  ruleSetController.updateRule
);
router.delete(
  '/rule-sets/:id/rules/:ruleId',
  requirePermission('risk.uw_rules', 'delete'),
  ruleIdValidator,
  ruleSetController.removeRule
);
router.put(
  '/rule-sets/:id/policy-matrix',
  requirePermission('risk.uw_rules', 'edit'),
  idValidator,
  ruleSetController.replacePolicy
);
router.put(
  '/rule-sets/:id/limit-ladder',
  requirePermission('risk.uw_rules', 'edit'),
  idValidator,
  ruleSetController.replaceLadder
);

module.exports = router;
