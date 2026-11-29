const express = require('express');
const router = express.Router();
const { authenticate, adminOnly } = require('../../../middleware/authMiddleware');
const { requireBrePolicyVault } = require('../../../middleware/brePolicyVaultMiddleware');
const breVaultController = require('../controllers/breVaultController');
const breAdminService = require('../services/bre/breAdminService');
const { cacheMiddleware, clearCache } = require('../../../middleware/cacheMiddleware');

const adminAuth = [authenticate, adminOnly];
const policyAuth = [authenticate, adminOnly, requireBrePolicyVault];

// ==========================================
// BRE / CREDIT POLICY VAULT (password gate)
// ==========================================
router.post('/vault/unlock', ...adminAuth, breVaultController.unlockVault);
router.get('/vault/status', ...adminAuth, breVaultController.getVaultStatus);

// ==========================================
// ADMIN BRE CRUD ROUTES (vault required when BRE_POLICY_VAULT_PASSWORD is set)
// ==========================================

/**
 * @route   GET /api/v1/admin/bre/rules
 * @desc    Get all BRE rules
 * @access  Admin
 */
router.get('/rules', ...policyAuth, cacheMiddleware(300), async (req, res) => {
    try {
        const rules = await breAdminService.getAllRules();
        res.json({ success: true, data: rules });
    } catch (error) {
        console.error('Error fetching all rules:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * @route   GET /api/v1/admin/bre/rules/categories
 * @desc    Get all BRE rule categories
 * @access  Admin
 */
router.get('/rules/categories', ...policyAuth, cacheMiddleware(300), async (req, res) => {
    try {
        const categories = await breAdminService.getAllCategories();
        res.json({ success: true, data: categories });
    } catch (error) {
        console.error('Error fetching rule categories:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * @route   GET /api/v1/admin/bre/rules/fields
 * @desc    Get BRE field master
 * @access  Admin
 */
router.get('/rules/fields', ...policyAuth, cacheMiddleware(300), async (req, res) => {
    try {
        const fields = await breAdminService.getFieldMaster();
        res.json({ success: true, data: fields });
    } catch (error) {
        console.error('Error fetching BRE fields:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});


/**
 * @route   GET /api/v1/admin/bre/rules/:id
 * @desc    Get a single BRE rule by ID
 * @access  Admin
 */
router.get('/rules/:id', ...policyAuth, cacheMiddleware(60), async (req, res) => {
    try {
        const rule = await breAdminService.getRuleById(req.params.id);
        res.json({ success: true, data: rule });
    } catch (error) {
        console.error(`Error fetching rule ${req.params.id}:`, error);
        res.status(404).json({ success: false, message: error.message });
    }
});

/**
 * @route   POST /api/v1/admin/bre/rules
 * @desc    Create a new BRE rule
 * @access  Admin
 */
router.post('/rules', ...policyAuth, async (req, res) => {
    try {
        const newRule = await breAdminService.createRule(req.body);
        await breService.clearBRECache();
        res.status(201).json({ success: true, data: newRule });
    } catch (error) {
        console.error('Error creating rule:', error);
        res.status(400).json({ success: false, message: error.message });
    }
});

/**
 * @route   PUT /api/v1/admin/bre/rules/:id
 * @desc    Update an existing BRE rule
 * @access  Admin
 */
router.put('/rules/:id', ...policyAuth, async (req, res) => {
    try {
        const updatedRule = await breAdminService.updateRule(req.params.id, req.body, req.user?.id);
        await breService.clearBRECache();
        await clearCache(req.user?.id || req.admin?.id);
        res.json({ success: true, data: updatedRule });
    } catch (error) {
        console.error(`Error updating rule ${req.params.id}:`, error);
        res.status(400).json({ success: false, message: error.message });
    }
});

/**
 * @route   DELETE /api/v1/admin/bre/rules/:id
 * @desc    Delete a BRE rule
 * @access  Admin
 */
router.delete('/rules/:id', ...policyAuth, async (req, res) => {
    try {
        const result = await breAdminService.deleteRule(req.params.id);
        await breService.clearBRECache();
        res.json({ success: true, data: result });
    } catch (error) {
        console.error(`Error deleting rule ${req.params.id}:`, error);
        res.status(404).json({ success: false, message: error.message });
    }
});

/**
 * @route   POST /api/v1/admin/bre/rules/activate-all
 * @desc    Activate all BRE rules
 * @access  Admin
 */
router.post('/rules/activate-all', ...policyAuth, async (req, res) => {
    try {
        const result = await breAdminService.activateAllRules();
        await breService.clearBRECache();
        res.json({ success: true, data: result });
    } catch (error) {
        console.error('Error activating all rules:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * @route   PATCH /api/v1/admin/bre/rules/:id/toggle
 * @desc    Toggle rule active status
 * @access  Admin
 */
router.patch('/rules/:id/toggle', ...policyAuth, async (req, res) => {
    try {
        const { is_active } = req.body;
        const result = await breAdminService.toggleRuleStatus(req.params.id, is_active);
        await breService.clearBRECache();
        res.json({ success: true, data: result });
    } catch (error) {
        console.error(`Error toggling rule ${req.params.id}:`, error);
        res.status(400).json({ success: false, message: error.message });
    }
});

/**
 * @route   GET /api/v1/admin/bre/policies
 * @desc    Get BRE policies
 * @access  Admin
 */
router.get('/policies', ...policyAuth, cacheMiddleware(300), async (req, res) => {
    try {
        const policies = await breAdminService.getAllPolicies();
        res.json({ success: true, data: policies });
    } catch (error) {
        console.error('Error fetching policies:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * @route   GET /api/v1/admin/bre/policies/:id
 * @desc    Get policy details
 * @access  Admin
 */
router.get('/policies/:id', ...policyAuth, cacheMiddleware(60), async (req, res) => {
    try {
        const policy = await breAdminService.getPolicyById(req.params.id);
        res.json({ success: true, data: policy });
    } catch (error) {
        console.error(`Error fetching policy ${req.params.id}:`, error);
        res.status(400).json({ success: false, message: error.message });
    }
});

/**
 * @route   POST /api/v1/admin/bre/policies
 * @desc    Create BRE policy
 * @access  Admin
 */
router.post('/policies', ...policyAuth, async (req, res) => {
    try {
        const policy = await breAdminService.createPolicy(req.body, req.user?.id);
        await breService.clearBRECache();
        res.status(201).json({ success: true, data: policy });
    } catch (error) {
        console.error('Error creating policy:', error);
        res.status(400).json({ success: false, message: error.message });
    }
});

/**
 * @route   PUT /api/v1/admin/bre/policies/:id
 * @desc    Update BRE policy
 * @access  Admin
 */
router.put('/policies/:id', ...policyAuth, async (req, res) => {
    try {
        const policy = await breAdminService.updatePolicy(req.params.id, req.body, req.user?.id);
        await breService.clearBRECache();
        res.json({ success: true, data: policy });
    } catch (error) {
        console.error(`Error updating policy ${req.params.id}:`, error);
        res.status(400).json({ success: false, message: error.message });
    }
});

/**
 * @route   GET /api/v1/admin/bre/history
 * @desc    Get BRE rule history
 * @access  Admin
 */
router.get('/history', ...policyAuth, cacheMiddleware(30), async (req, res) => {
    try {
        const history = await breAdminService.getRuleHistory(req.query.rule_id || null, req.query.limit || 100);
        res.json({ success: true, data: history });
    } catch (error) {
        console.error('Error fetching BRE history:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * @route   GET /api/v1/admin/bre/rules/:id/history
 * @desc    Get BRE history for one rule
 * @access  Admin
 */
router.get('/rules/:id/history', ...policyAuth, cacheMiddleware(30), async (req, res) => {
    try {
        const history = await breAdminService.getRuleHistory(req.params.id, req.query.limit || 100);
        res.json({ success: true, data: history });
    } catch (error) {
        console.error(`Error fetching history for rule ${req.params.id}:`, error);
        res.status(500).json({ success: false, message: error.message });
    }
});

const breService = require('../../bre/service/breservice');

// ==========================================
// ADMIN MANUAL REVIEW ROUTES
// ==========================================

/**
 * @route   GET /api/v1/admin/bre/admin/manual-reviews
 * @desc    Get pending manual reviews
 * @access  Admin
 */
router.get('/admin/manual-reviews', ...adminAuth, cacheMiddleware(30), async (req, res) => {
    try {
        const { page = 1, limit = 20 } = req.query;
        const result = await breService.getPendingManualReviews(parseInt(page), parseInt(limit));
        res.json({
            success: true,
            data: result.reviews, // Frontend expects data to be the array
            pagination: result.pagination
        });
    } catch (error) {
        console.error('Error fetching manual reviews:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * @route   POST /api/v1/admin/bre/admin/manual-decision
 * @desc    Update manual decision
 * @access  Admin
 */
router.post('/admin/manual-decision', ...adminAuth, async (req, res) => {
    try {
        const evaluationId =
            req.body.evaluation_id ??
            req.body.evaluated_application_id ??
            req.body.evaluationId;
        const { decision } = req.body;
        const notes = req.body.notes != null && req.body.notes !== '' ? req.body.notes : null;

        if (evaluationId == null || evaluationId === '') {
            return res.status(400).json({
                success: false,
                message: 'evaluation_id is required',
            });
        }

        const result = await breService.updateManualDecision(
            evaluationId,
            decision,
            notes,
            req.user.id
        );
        res.json({ success: true, data: result });
    } catch (error) {
        console.error('Error updating manual decision:', error);
        res.status(400).json({ success: false, message: error.message });
    }
});

/**
 * @route   GET /api/v1/admin/bre/admin/evaluations
 * @desc    Get all evaluations
 * @access  Admin
 */
// No response cache — must reflect latest row immediately after RE-RUN
router.get('/admin/evaluations', ...adminAuth, async (req, res) => {
    try {
        const { user_id, application_id, limit = 50 } = req.query;
        const evaluations = await breService.getEvaluationHistory(
            user_id || null,
            application_id || null,
            parseInt(limit)
        );
        res.json({ success: true, data: evaluations });
    } catch (error) {
        console.error('Error fetching evaluations:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * @route   POST /api/v1/admin/bre/admin/re-evaluate
 * @desc    Re-evaluate application
 * @access  Admin
 */
router.post('/admin/re-evaluate', ...adminAuth, async (req, res) => {
    try {
        const { user_id, application_id, rule_type, force } = req.body;
        if (!user_id) {
            return res.status(400).json({ success: false, message: 'user_id is required' });
        }
        const evaluation = await breService.adminReEvaluate(
            user_id,
            application_id || null,
            rule_type || null,
            { force: Boolean(force) }
        );
        const { clearCache } = require('../../../middleware/cacheMiddleware');
        await clearCache(req.user.id);
        await breService.clearBRECache();
        res.json({ success: true, data: evaluation, message: 'Application re-evaluated successfully' });
    } catch (error) {
        if (error.code === 'BRE_COOLDOWN') {
            return res.status(429).json({
                success: false,
                code: error.code,
                message: error.message,
                retry_after_sec: error.retryAfterSec,
                data: error.existing || null
            });
        }
        if (error.code === 'BRE_IN_PROGRESS') {
            return res.status(409).json({
                success: false,
                code: error.code,
                message: error.message,
                retry_after_sec: error.retryAfterSec
            });
        }
        console.error('Error re-evaluating:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * @route   POST /api/v1/admin/bre/admin/simulate
 * @desc    Simulate BRE evaluation using ad-hoc payload
 * @access  Admin
 */
router.post('/admin/simulate', ...policyAuth, async (req, res) => {
    try {
        const { input_payload = {}, rule_type = null, policy_id = null } = req.body;
        const result = await breService.simulateEvaluation(input_payload, rule_type, policy_id, req.user?.id);
        res.json({ success: true, data: result });
    } catch (error) {
        console.error('Error simulating BRE evaluation:', error);
        res.status(400).json({ success: false, message: error.message });
    }
});

// ==========================================
// CRIF TEST TOOL (live Digitap pull for admin testing)
// ==========================================
const crifTestController = require('../controllers/crifTestController');

/**
 * @route   POST /api/v1/admin/bre/crif-test/lookup
 * @desc    Look up customer by mobile, return pre-filled CRIF form fields from DB
 * @access  Admin
 */
router.post('/crif-test/lookup', ...adminAuth, crifTestController.lookup);

/**
 * @route   POST /api/v1/admin/bre/crif-test/pull
 * @desc    Fire a live Digitap CRIF pull and persist to tbl_cibil_reports
 * @access  Admin
 */
router.post('/crif-test/pull', ...adminAuth, crifTestController.pull);

module.exports = router;
