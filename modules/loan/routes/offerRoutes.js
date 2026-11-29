const express = require('express');
const router = express.Router();
const offerService = require('../services/offer/offerService');
const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
const { authenticate, adminOnly, verifyLoanOwnership } = require('../../../middleware/authMiddleware');
const { cacheMiddleware, clearCache, clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
const { uploadVideo } = require('../../../config/upload');
const { attachUploadUserId } = require('../../../middleware/uploadUserContext');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');

// Accept application_number (e.g. BLMSZVUWZ774ZB) or legacy numeric id in :applicationId
router.param('applicationId', async (req, res, next, value) => {
  try {
    const id = await resolveApplicationRef(value);
    req.params.applicationId = String(id);
    next();
  } catch {
    return res.status(404).json({ status: 0, message: 'Application not found' });
  }
});

// ==========================================
// ADMIN OFFER ROUTES
// ==========================================

/**
 * @route   POST /api/v1/loan/offers/:applicationId/send
 * @desc    Send offer to customer
 * @access  Admin only
 */
router.post('/:applicationId/send', authenticate, adminOnly, async (req, res) => {
    try {
        const { applicationId } = req.params;
        const {
            product_id,
            approved_amount,
            tenure_days,
            interest_rate_daily,
            fee_breakdown,
            admin_remarks
        } = req.body;

        const amountNum = Number(approved_amount);
        const tenureNum = Number(tenure_days);
        if (!Number.isFinite(amountNum) || amountNum <= 0 || !Number.isFinite(tenureNum) || tenureNum <= 0) {
            return res.status(400).json({
                status: 0,
                message: 'Approved amount and tenure are required and must be greater than zero'
            });
        }

        const result = await offerService.sendOffer(
            applicationId,
            {
                product_id: product_id != null ? Number(product_id) : undefined,
                approved_amount: amountNum,
                tenure_days: tenureNum,
                interest_rate_daily,
                fee_breakdown,
                admin_remarks
            },
            req.user.id,
            req.user.role
        );

        // The stakeholder clear skips the customer if its own lookup fails; clear them directly too
        await Promise.all([
            clearApplicationStakeholderCaches(applicationId, req.user.id),
            result?.user_id ? clearCache(result.user_id) : null,
        ]);
        clearApplicationDetailCache(applicationId);

        res.json({
            status: 1,
            message: 'Offer sent successfully',
            data: result
        });
    } catch (error) {
        console.error('Send offer error:', error);
        res.status(400).json({
            status: 0,
            message: error.message
        });
    }
});

/**
 * @route   GET /api/v1/loan/offers/:applicationId/revisions
 * @desc    Customer change requests for this offer (newest first)
 * @access  Admin only
 */
router.get('/:applicationId/revisions', authenticate, adminOnly, async (req, res) => {
    try {
        const data = await offerService.getRevisionRequests(req.params.applicationId);
        res.json({ status: 1, message: 'Revision requests fetched', data });
    } catch (error) {
        console.error('Get offer revisions error:', error);
        res.status(400).json({ status: 0, message: error.message });
    }
});

// ==========================================
// CUSTOMER OFFER ROUTES
// ==========================================

/**
 * @route   POST /api/v1/loan/offers/:applicationId/request-revision
 * @desc    Customer asks for a changed amount / tenure (max 2 per application)
 * @access  Customer (loan owner)
 */
router.post('/:applicationId/request-revision', authenticate, async (req, res) => {
    try {
        const userId = req.user.userId || req.user.id;
        const { applicationId } = req.params;
        const { requested_amount, requested_tenure_days, requested_repayment_date, customer_note } = req.body || {};

        const result = await offerService.requestRevision(applicationId, userId, {
            requested_amount,
            requested_tenure_days,
            requested_repayment_date,
            customer_note,
        });

        await clearCache(userId);
        await clearApplicationStakeholderCaches(applicationId, userId);
        clearApplicationDetailCache(applicationId);

        res.json({ status: 1, message: result.message, data: result });
    } catch (error) {
        console.error('Request offer revision error:', error);
        res.status(400).json({ status: 0, message: error.message });
    }
});

/**
 * @route   GET /api/v1/loan/offers/:applicationId
 * @desc    Get pending offer details for customer
 * @access  Customer (loan owner)
 */
router.get('/:applicationId', authenticate, cacheMiddleware(60), async (req, res) => {
    try {
        // Handle both user and admin tokens
        const userId = req.user.userId || req.user.id;
        const userRole = req.user.role || (req.user.isAdmin ? 'admin' : 'customer');

        const offer = await offerService.getOfferDetails(
            req.params.applicationId,
            userId,
            userRole
        );

        res.json({
            status: 1,
            message: 'Offer details fetched successfully',
            data: offer
        });
    } catch (error) {
        console.error('Get offer error:', error);
        res.status(404).json({
            status: 0,
            message: error.message
        });
    }
});

/**
 * @route   POST /api/v1/loan/offers/:applicationId/accept
 * @desc    Accept offer with video declaration
 * @access  Customer (loan owner)
 */
router.post(
    '/:applicationId/accept',
    authenticate,
    attachUploadUserId,
    uploadVideo.single('video'),
    async (req, res) => {
        try {
            let videoUrl = req.file?.path || req.body.video_url;
            if (!req.file && videoUrl) {
                const s3Service = require('../../../services/infra/s3Service');
                s3Service.validateOwnedStorageUrl(videoUrl);
            }

            // Handle potential difference in token payload
            const userId = req.user.userId || req.user.id;

            const result = await offerService.acceptOffer(
                req.params.applicationId,
                userId,
                videoUrl // Can be null
            );

            await Promise.all([
                clearApplicationStakeholderCaches(req.params.applicationId),
                clearCache(userId),
            ]);
            clearApplicationDetailCache(req.params.applicationId);

            res.json({
                status: 1,
                message: result.message,
                data: result
            });
        } catch (error) {
            console.error('Accept offer error:', error);
            res.status(400).json({
                status: 0,
                message: error.message
            });
        }
    }
);

/**
 * @route   POST /api/v1/loan/offers/:applicationId/reject
 * @desc    Reject the offer
 * @access  Customer (loan owner)
 */
router.post('/:applicationId/reject', authenticate, async (req, res) => {
    try {
        const { rejection_reason } = req.body;
        const userId = req.user.userId || req.user.id;

        const result = await offerService.rejectOffer(
            req.params.applicationId,
            userId,
            rejection_reason
        );

        await clearCache(userId);

        res.json({
            status: 1,
            message: result.message,
            data: result
        });
    } catch (error) {
        console.error('Reject offer error:', error);
        res.status(400).json({
            status: 0,
            message: error.message
        });
    }
});

module.exports = router;
