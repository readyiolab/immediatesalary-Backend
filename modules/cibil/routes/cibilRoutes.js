const express = require('express');
const router = express.Router();
const cibilController = require('../controller/cibilController');
const { authenticate, adminOnly } = require('../../../middleware/authMiddleware');
const { adminLimiter } = require('../../../middleware/rateLimiter');

router.use(authenticate);
router.use(adminOnly);
router.use(adminLimiter);

// Legacy / manual tools
router.post('/generate-tudf', cibilController.generateTudf.bind(cibilController));
router.post('/generate-from-db', cibilController.generateFromDB.bind(cibilController));
router.post('/validate-db', cibilController.validateDBData.bind(cibilController));
router.get('/template', cibilController.downloadTemplate.bind(cibilController));
router.get('/header-defaults', cibilController.getHeaderDefaults.bind(cibilController));
router.get('/mappings/gender', cibilController.listGenderMappings.bind(cibilController));

// Reporting cycles
router.post('/reporting-cycles', cibilController.createCycle.bind(cibilController));
router.get('/reporting-cycles', cibilController.listCycles.bind(cibilController));
router.get('/reporting-cycles/:id', cibilController.getCycle.bind(cibilController));
router.post(
  '/reporting-cycles/:id/load',
  cibilController.loadCycleAccounts.bind(cibilController)
);
router.get('/reporting-cycles/:id/grid', cibilController.getCycleGrid.bind(cibilController));
router.get(
  '/reporting-cycles/:id/validation-errors',
  cibilController.getValidationErrors.bind(cibilController)
);
router.post(
  '/reporting-cycles/:id/generate',
  cibilController.generateCycle.bind(cibilController)
);
router.get(
  '/reporting-cycles/:id/download',
  cibilController.downloadCycle.bind(cibilController)
);
router.post(
  '/reporting-cycles/:id/submit',
  cibilController.submitCycle.bind(cibilController)
);

module.exports = router;
