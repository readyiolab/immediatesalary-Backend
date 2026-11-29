const express = require('express');
const router = express.Router();
const { authenticate, adminOnly } = require('../../../middleware/authMiddleware');
const { userLimiter } = require('../../../middleware/rateLimiter');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');
const { exceptionValidator } = require('../validators/eligibilityValidators');
const eligibilityController = require('../controllers/eligibilityController');

router.use(authenticate);
router.use(adminOnly);
router.use(userLimiter);

router.param('applicationId', async (req, res, next, value) => {
  try {
    const id = await resolveApplicationRef(value);
    req.params.applicationId = String(id);
    next();
  } catch {
    return res.status(404).json({ status: 0, message: 'Application not found' });
  }
});

router.post('/:applicationId/eligibility/assess', eligibilityController.assess);
router.post(
  '/:applicationId/eligibility/exception',
  exceptionValidator,
  eligibilityController.exception
);
router.get('/:applicationId/eligibility', eligibilityController.get);

module.exports = router;
