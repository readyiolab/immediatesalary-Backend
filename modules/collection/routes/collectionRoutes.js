/**
 * Collection Routes
 * Routes for collection management, penalties, and overdue handling
 */

const express = require('express');
const router = express.Router();
const collectionController = require('../controllers/collectionController');
const { verifyAdminToken } = require('../../../middleware/authMiddleware');
const { adminLimiter } = require('../../../middleware/rateLimiter');
const { cacheMiddleware } = require('../../../middleware/cacheMiddleware');

// All routes require admin authentication
router.use(verifyAdminToken);
router.use(adminLimiter);

// Legal notices are generated per borrower; sending requires a supervisor role.
router.get('/legal-notices/eligible', collectionController.getLegalNoticeEligibleLoans);
router.post('/legal-notices/batches', collectionController.createLegalNoticeBatch);
router.get('/legal-notices/batches', collectionController.listLegalNoticeBatches);
router.get('/legal-notices/batches/:batchId', collectionController.getLegalNoticeBatch);
router.post('/legal-notices/batches/:batchId/send', collectionController.sendLegalNoticeBatch);
router.get(
    '/legal-notices/batches/:batchId/notices/:noticeId/pdf',
    collectionController.downloadLegalNoticePdf
);

// ==========================================
// OVERDUE & PENALTY ROUTES
// ==========================================

/**
 * @route GET /api/admin/collection/overdue
 * @desc Get all overdue repayments with penalty calculations
 * @access Admin (Collection Manager, Operations, Super Admin)
 */
// Cached for 60 seconds to prevent DB overload during concurrent access. Invalidated instantly on collections mutation.
router.get('/overdue', cacheMiddleware(60), collectionController.getOverdueRepayments);

/**
 * @route GET /api/admin/collection/penalty/:repaymentId
 * @desc Get penalty details for a specific repayment
 * @access Admin (Collection Manager, Operations, Super Admin)
 */
router.get('/penalty/:repaymentId',
    cacheMiddleware(60),
    collectionController.getPenaltyDetails
);

/**
 * @route POST /api/admin/collection/penalty/apply
 * @desc Manually trigger daily penalty calculation
 * @access Admin (Super Admin only)
 */
router.post('/penalty/apply',
    collectionController.applyDailyPenalties
);

// ==========================================
// BORROWER CONTACT ROUTES
// ==========================================

/**
 * @route GET /api/admin/collection/borrower/:userId/contact
 * @desc Get borrower contact information for collection
 * @access Admin (Collection Manager, Operations, Super Admin)
 */
router.get('/borrower/:userId/contact',
    cacheMiddleware(60),
    collectionController.getBorrowerContact
);

// ==========================================
// COLLECTION REMARKS & FOLLOW-UP ROUTES
// ==========================================

/**
 * @route POST /api/admin/collection/remarks
 * @desc Add a collection remark for a loan
 * @access Admin (Collection Manager, Operations, Super Admin)
 */
router.post('/remarks',
    collectionController.addCollectionRemark
);

/**
 * @route GET /api/admin/collection/remarks/:loanApplicationId
 * @desc Get collection remarks for a loan
 * @access Admin (Collection Manager, Operations, Super Admin)
 */
router.get('/remarks/:loanApplicationId',
    cacheMiddleware(60),
    collectionController.getCollectionRemarks
);

/**
 * @route PUT /api/admin/collection/followup
 * @desc Update follow-up status for a loan
 * @access Admin (Collection Manager, Operations, Super Admin)
 */
router.put('/followup',
    collectionController.updateFollowUpStatus
);

// ==========================================
// REPORTS & DASHBOARD ROUTES
// ==========================================

/**
 * @route GET /api/admin/collection/report
 * @desc Generate overdue report with bucket-wise breakdown
 * @access Admin (Collection Manager, Operations, Super Admin)
 */
router.get('/report',
    cacheMiddleware(300),
    collectionController.generateOverdueReport
);

/**
 * @route GET /api/admin/collection/dashboard
 * @desc Get collection dashboard statistics
 * @access Admin (Collection Manager, Operations, Super Admin)
 */
router.get('/dashboard',
    cacheMiddleware(60),
    collectionController.getCollectionDashboard
);

/**
 * Daily Collection Dashboard — ledger-accurate receipts for IST date windows
 */
router.get('/daily-collections',
    cacheMiddleware(30),
    collectionController.getDailyCollections
);
router.get('/daily-collections/summary',
    cacheMiddleware(30),
    collectionController.getDailyCollectionSummary
);
router.get('/daily-collections/export',
    collectionController.exportDailyCollections
);
router.get('/daily-collections/customer/:userId',
    cacheMiddleware(30),
    collectionController.getDailyCollectionCustomerHistory
);

/**
 * @route GET /api/admin/collection/mis/pending-export
 * @desc Download Pending Collection MIS (CSV/XLSX), filtered by due date
 * @access Collection Manager, Underwriter, Operations, Super Admin
 */
router.get('/mis/pending-export',
    collectionController.exportPendingCollectionMIS
);

router.get('/mis/productivity-export',
    collectionController.exportCollectorProductivity
);

// ==========================================
// PROMISE TO PAY (PTP) ROUTES
// ==========================================

// No response cache — list must reflect new PTPs and status updates immediately
router.post('/ptp', collectionController.recordPTP);
router.get('/ptp', collectionController.getPTPs);
router.patch('/ptp/:id/status', collectionController.updatePTPStatus);

// ==========================================
// TODAY WORK + BUCKET ALLOCATION
// ==========================================

router.get('/today-work', collectionController.getTodayWork);
router.get('/team', collectionController.getTeamOverview);
router.get('/buckets', collectionController.getBuckets);
router.get('/agents', collectionController.getCollectionAgents);
router.post('/agents', collectionController.upsertCollectionAgent);
router.post('/buckets/allocate', collectionController.allocateAgents);

// ==========================================
// SETTLEMENT ROUTES (MAKER-CHECKER)
// ==========================================

router.get('/search-loans', collectionController.searchLoans);
router.get('/settlement-details/:loanApplicationId', collectionController.getSettlementDetails);
router.post('/settlement/request', collectionController.requestSettlement);
router.get('/settlements', collectionController.getSettlements);
router.patch('/settlement/:id/action', collectionController.actionSettlement);
router.post('/settlement/:id/record-payment', collectionController.recordSettlementPayment);

// ==========================================
// COLLECTION PUNCH (maker-checker → close)
// ==========================================

router.get('/punch/pending', collectionController.getPendingCollectionPunches);
// Header bell for checker roles; cached in-process for 15s, busted on every punch/proof change
router.get('/approvals/summary', collectionController.getApprovalSummary);
router.get('/punch/:applicationId/prefill', collectionController.getCollectionPunchPrefill);
router.post('/punch', collectionController.submitCollectionPunch);
router.patch('/punch/:id', collectionController.updateCollectionPunch);
router.post('/punch/:id/approve', collectionController.approveCollectionPunch);
router.post('/punch/:id/reject', collectionController.rejectCollectionPunch);

// ==========================================
// TARGETS / RISK
// ==========================================

router.get('/targets', collectionController.listCollectionTargets);
router.post('/targets', collectionController.upsertCollectionTarget);
router.get('/risk/:loanApplicationId', collectionController.getCustomerRisk);

// ==========================================
// BUREAU REPORTING ROUTES
// ==========================================

/**
 * @route GET /api/admin/collection/bureau/history
 * @desc Get bureau export history
 * @access Admin (Super Admin)
 */
router.get('/bureau/history',
    collectionController.getBureauExportHistory
);

/**
 * @route POST /api/admin/collection/bureau/export
 * @desc Trigger manual bureau export
 * @access Admin (Super Admin)
 */
router.post('/bureau/export',
    collectionController.exportBureauReport
);

module.exports = router;
