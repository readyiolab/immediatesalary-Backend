const express = require('express');
const router = express.Router();
const breService = require('../service/breservice');
const { authenticate, adminOnly } = require('../../../middleware/authMiddleware');
const { cacheMiddleware } = require('../../../middleware/cacheMiddleware');

// ==========================================
// USER ROUTES (Protected)
// ==========================================

/**
 * @route   POST /api/bre/evaluate
 * @desc    Evaluate application against BRE rules
 * @access  Private
 */
router.post('/evaluate', authenticate, async (req, res) => {
    try {
        const { application_id, rule_type } = req.body;

        const evaluation = await breService.evaluateAndSave(
            req.user.id,
            application_id || null,
            rule_type || null
        );

        res.json({
            success: true,
            message: 'Application evaluated successfully',
            data: evaluation
        });
    } catch (error) {
        console.error('Evaluation error:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

/**
 * @route   GET /api/bre/evaluation/:id
 * @desc    Get evaluation by ID
 * @access  Private
 */
router.get('/evaluation/:id', authenticate, async (req, res) => {
    try {
        const evaluation = await breService.getEvaluationById(req.params.id);
        if (!evaluation) {
            return res.status(404).json({ success: false, message: 'Evaluation not found' });
        }

        const isAdmin = !!(req.user?.isAdmin || req.admin);
        const callerId = req.user?.userId || req.user?.id;
        const ownerId = evaluation.user_id;
        if (!isAdmin && Number(ownerId) !== Number(callerId)) {
            return res.status(403).json({
                success: false,
                message: 'Access denied: You do not own this evaluation',
            });
        }

        res.json({
            success: true,
            data: evaluation
        });
    } catch (error) {
        console.error('Get evaluation error:', error);
        res.status(404).json({
            success: false,
            message: error.message
        });
    }
});

/**
 * @route   GET /api/bre/my-evaluations
 * @desc    Get user's evaluation history
 * @access  Private
 */
router.get('/my-evaluations', authenticate, async (req, res) => {
    try {
        const { limit = 10 } = req.query;

        const evaluations = await breService.getEvaluationHistory(
            req.user.id,
            null,
            parseInt(limit)
        );

        res.json({
            success: true,
            data: evaluations
        });
    } catch (error) {
        console.error('Get evaluations error:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

/**
 * @route   GET /api/bre/application/:applicationId/evaluations
 * @desc    Get evaluations for specific application
 * @access  Private
 */
// No response cache — PM2 cluster L1 cache caused stale BRE after RE-RUN on another worker
router.get('/application/:applicationId/evaluations', authenticate, async (req, res) => {
    try {
        const { limit = 5 } = req.query;

        // Admins (both super_admin and regular admin) can see any evaluation.
        // We check for isAdmin flag or presence of the admin object from middleware.
        const isPrivileged = req.user.isAdmin || req.admin || req.user.role === 'admin' || req.user.role === 'super_admin' || req.user.role === 'org_admin';
        const userId = isPrivileged ? null : (req.user.userId || req.user.id);

        const evaluations = await breService.getEvaluationHistory(
            userId,
            req.params.applicationId,
            parseInt(limit)
        );

        res.json({
            success: true,
            data: evaluations
        });
    } catch (error) {
        console.error('Get application evaluations error:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

// ==========================================
// ADMIN ROUTES (Admin Only)
// ==========================================

/**
 * @route   GET /api/admin/bre/evaluations
 * @desc    Get all evaluations (admin view)
 * @access  Admin
 */
router.get('/admin/evaluations', authenticate, adminOnly, async (req, res) => {
    try {
        const { user_id, application_id, limit = 50 } = req.query;

        const evaluations = await breService.getEvaluationHistory(
            user_id || null,
            application_id || null,
            parseInt(limit)
        );

        res.json({
            success: true,
            data: evaluations
        });
    } catch (error) {
        console.error('Get all evaluations error:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

/**
 * @route   GET /api/admin/bre/manual-reviews
 * @desc    Get pending manual reviews
 * @access  Admin
 */
router.get('/admin/manual-reviews', authenticate, adminOnly, async (req, res) => {
    try {
        const { page = 1, limit = 20 } = req.query;

        const result = await breService.getPendingManualReviews(
            parseInt(page),
            parseInt(limit)
        );

        res.json({
            success: true,
            data: result.reviews,
            pagination: result.pagination
        });
    } catch (error) {
        console.error('Get manual reviews error:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

/**
 * @route   POST /api/admin/bre/manual-decision
 * @desc    Update manual decision on evaluation
 * @access  Admin
 */
router.post('/admin/manual-decision', authenticate, adminOnly, async (req, res) => {
    try {
        const { evaluation_id, decision, notes } = req.body;

        if (!evaluation_id || !decision) {
            return res.status(400).json({
                success: false,
                message: 'evaluation_id and decision are required'
            });
        }

        if (!['approved', 'rejected', 'pending'].includes(decision)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid decision. Must be: approved, rejected, or pending'
            });
        }

        const evaluation = await breService.updateManualDecision(
            evaluation_id,
            decision,
            notes || null,
            req.user.id
        );

        res.json({
            success: true,
            message: 'Manual decision updated successfully',
            data: evaluation
        });
    } catch (error) {
        console.error('Update manual decision error:', error);
        res.status(400).json({
            success: false,
            message: error.message
        });
    }
});

/**
 * @route   POST /api/admin/bre/re-evaluate
 * @desc    Re-evaluate an application (admin)
 * @access  Admin
 */
router.post('/admin/re-evaluate', authenticate, adminOnly, async (req, res) => {
    try {
        const { user_id, application_id, rule_type, force } = req.body;

        if (!user_id) {
            return res.status(400).json({
                success: false,
                message: 'user_id is required'
            });
        }

        const evaluation = await breService.adminReEvaluate(
            user_id,
            application_id || null,
            rule_type || null,
            { force: Boolean(force) }
        );

        res.json({
            success: true,
            message: 'Application re-evaluated successfully',
            data: evaluation
        });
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
        console.error('Re-evaluation error:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

module.exports = router;
