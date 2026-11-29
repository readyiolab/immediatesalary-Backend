const loanService = require('../services/application/loanService');
const reloanService = require('../services/application/reloanService');
const offerService = require('../services/offer/offerService');
const analyticsService = require('../services/analytics/analyticsService');
const {
  successResponse,
  createdResponse,
  errorResponse,
  serverError,
  getClientIpAddress
} = require('../../../utils/common/helpers');

const { clearCache, clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
// ==========================================

// GET DASHBOARD STATUS
// ==========================================
exports.getDashboardStatus = async (req, res) => {
  try {
    let userId = req.user.userId || req.user.id;
    if (!userId) {
      return errorResponse(res, 'Invalid session', 401);
    }

    if (req.user.isAdmin) {
      if (req.query.targetUserId) userId = parseInt(req.query.targetUserId, 10);
      else if (req.query.userId) userId = parseInt(req.query.userId, 10);
    }

    const result = await loanService.getUserDashboardStatus(userId);
    return successResponse(res, 'Dashboard status fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

// ==========================================
// CHECK ELIGIBILITY
// ==========================================
exports.checkEligibility = async (req, res) => {
  try {
    let userId = req.user.userId;
    if (req.user.isAdmin && req.body?.targetUserId) {
      userId = parseInt(req.body.targetUserId, 10);
    }
    const result = await loanService.checkEligibility(userId, req.body, {
      isAdmin: Boolean(req.user.isAdmin),
      adminUser: req.user,
    });
    
    const finalUserId = result.targetUserId || userId;
    // Clear cache to ensure fresh profile data for subsequent steps (e.g. eKYC pre-fill)
    await clearCache(finalUserId);
    if (finalUserId !== userId) {
      await clearCache(userId);
    }
    
    return successResponse(res, 'Eligibility check passed', result);
  } catch (error) {
    const errorMsg = error.message || '';

    if (error.creditPolicy) {
      return errorResponse(res, error.message || 'Not eligible to apply', 403, {
        code: error.code || error.creditPolicy.code,
        creditPolicy: error.creditPolicy,
      });
    }
    
    // Structured error handling for common validation failures
    let structuredErrors = null;
    if (errorMsg.includes('mobile number')) {
      structuredErrors = [{ path: 'mobile', msg: error.message }];
    } else if (errorMsg.includes('PAN card')) {
      structuredErrors = [{ path: 'pancard', msg: error.message }];
    } else if (errorMsg.toLowerCase().includes('email')) {
      structuredErrors = [{ path: 'personalEmail', msg: error.message }];
    } else if (errorMsg.includes('Age must')) {
      structuredErrors = [{ path: 'dob', msg: error.message }];
    } else if (errorMsg.includes('Minimum monthly income') || errorMsg.toLowerCase().includes('income')) {
      structuredErrors = [{ path: 'netMonthlyIncome', msg: error.message }];
    }

    if (
      errorMsg.includes('Invalid') ||
      errorMsg.includes('Age must') ||
      errorMsg.includes('Minimum') ||
      errorMsg.includes('already registered') ||
      errorMsg.includes('already linked') ||
      errorMsg.includes('verify your email') ||
      errorMsg.includes('active loan') ||
      errorMsg.includes('in progress') ||
      errorMsg.includes('complete repayment')
    ) {
      return errorResponse(res, error.message, 400, structuredErrors || [{ path: 'general', msg: error.message }]);
    }
    return serverError(res, error);
  }
};

// ==========================================
// GET LOAN SETTINGS
// ==========================================
exports.getLoanSettings = async (req, res) => {
  try {
    const settings = await loanService.getLoanSettings();
    return successResponse(res, 'Loan settings fetched', settings);
  } catch (error) {
    return serverError(res, error);
  }
};

// ==========================================
// CALCULATE LOAN OFFER
// ==========================================
exports.calculateLoan = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { principalAmount, tenureDays } = req.body;
    const result = await loanService.calculateLoan(userId, principalAmount, tenureDays);
    return successResponse(res, 'Loan calculated', result);
  } catch (error) {
    if (error.message.includes('Please complete') || error.message.includes('Maximum')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.startReloan = async (req, res) => {
  try {
    const userId = req.user.userId || req.user.id;
    if (!userId) return errorResponse(res, 'Invalid session', 401);
    const result = await reloanService.startReloan(userId, { initiatedBy: 'customer' });
    await clearCache(userId);
    return successResponse(res, 'Reloan started. Complete the Account Aggregator link.', result);
  } catch (error) {
    if (!error.statusCode) return serverError(res, error);
    return errorResponse(res, error.message, error.statusCode);
  }
};

exports.getReloanStatus = async (req, res) => {
  try {
    const userId = req.user.userId || req.user.id;
    if (!userId) return errorResponse(res, 'Invalid session', 401);
    const result = await reloanService.getReloanStatus(userId);
    return successResponse(res, 'Reloan status', result);
  } catch (error) {
    return serverError(res, error);
  }
};

// ==========================================
// INITIALIZE LOAN APPLICATION
// ==========================================
// âœ… UPDATED: Now accepts optional principalAmount and tenureDays
exports.initializeApplication = async (req, res) => {
  try {
    const userId = req.user.userId;
    const ipAddress = getClientIpAddress(req);

    // âœ… FIX: Extract optional loan details from request
    const {
      purpose,
      purposeDescription,
      deviceId,
      principalAmount,  // âœ… NEW: Optional
      tenureDays        // âœ… NEW: Optional
    } = req.body;

    // Call service with all extracted data
    const result = await loanService.initializeLoanApplication(userId, {
      purpose,
      purposeDescription,
      deviceId,
      ipAddress,
      principalAmount,  // âœ… PASS TO SERVICE
      tenureDays        // âœ… PASS TO SERVICE
    });

    await clearCache(userId);

    return createdResponse(res, 'Loan application initialized', result);
  } catch (error) {
    if ((error.code && (String(error.code).startsWith('BUREAU_') || error.code === 'REJECT_COOL_OFF')) || error.creditPolicy) {
      return errorResponse(res, error.message || 'Not eligible to apply', 403, {
        code: error.code || error.creditPolicy?.code,
        creditPolicy: error.creditPolicy || null,
      });
    }
    if (error.message.includes('already have')) {
      return errorResponse(res, error.message, 400, { existingApplication: null });
    }
    return serverError(res, error);
  }
};

// ==========================================
// SUBMIT LOAN APPLICATION (Previously Create)
// ==========================================
exports.createLoanApplication = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await loanService.submitLoanApplication(userId, req.body);

    await clearCache(userId);

    return successResponse(res, 'Loan application submitted successfully', result);

  } catch (error) {
    if ((error.code && String(error.code).startsWith('BUREAU_')) || error.creditPolicy) {
      return errorResponse(res, error.message || 'Not eligible to apply', 403, {
        code: error.code || error.creditPolicy?.code,
        creditPolicy: error.creditPolicy || null,
      });
    }
    if (error.message.includes('already have') || error.message.includes('Please complete') || error.message.includes('Maximum') || error.message.includes('draft state')) {
      return errorResponse(res, error.message, 400,
        error.message.includes('already have') ? { existingApplication: null } : null
      );
    }
    return serverError(res, error);
  }
};

// ==========================================
// GET USER LOAN APPLICATIONS
// ==========================================
exports.getUserLoanApplications = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await loanService.getUserLoanApplications(userId, req.query);
    return successResponse(res, 'Loan applications fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

// ==========================================
// GET LOAN APPLICATION DETAILS
// ==========================================
exports.getLoanApplicationDetails = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { applicationId } = req.params;
    const result = await loanService.getLoanApplicationDetails(userId, applicationId);
    return successResponse(res, 'Loan application details fetched', result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

// ==========================================
// SUBMIT LOAN APPLICATION
// ==========================================
exports.submitLoanApplication = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { applicationId } = req.params;
    const result = await loanService.submitLoanApplication(userId, applicationId);

    await clearCache(userId);

    return successResponse(res, 'Loan application submitted successfully', result);

  } catch (error) {
    if (error.message.includes('not found') || error.message.includes('already submitted') || error.message.includes('Please complete')) {
      const status = error.message.includes('not found') ? 404 : 400;
      return errorResponse(res, error.message, status,
        error.message.includes('Please complete') ? { missingSteps: [] } : null
      );
    }
    return serverError(res, error);
  }
};

// ==========================================
// GET APPLICATION PROGRESS
// ==========================================
exports.getApplicationProgress = async (req, res) => {
  try {
    let userId = req.user.userId;
    const { applicationId } = req.params;
    if (req.user.isAdmin && req.query.targetUserId) {
      userId = parseInt(req.query.targetUserId, 10);
    }

    const result = await loanService.getApplicationProgress(userId, applicationId || null);
    return successResponse(res, 'Application progress fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

// ==========================================
// MARK STEP AS COMPLETE
// ==========================================
exports.completeStep = async (req, res) => {
  try {
    let userId = req.user.userId;
    const { stepName, data, applicationId, targetUserId } = req.body;

    if (!stepName) {
      return errorResponse(res, 'Step Name is required', 400);
    }

    if (req.user.isAdmin && targetUserId) {
      userId = parseInt(targetUserId, 10);
    }

    const result = await loanService.completeStep(userId, stepName, data, applicationId);
    clearCache(userId).catch((err) =>
      console.error('[Loan] Step cache clear failed:', err.message)
    );
    return successResponse(res, 'Step marked as completed', result);
  } catch (error) {
    if (
      error.statusCode === 400 ||
      error.code === 'AA_CONSENT_REQUIRED' ||
      (error.message &&
        (error.message.includes('Account Aggregator consent') ||
          error.message.includes('Bank Account Aggregator')))
    ) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// ðŸ”µ ACCEPT LOAN OFFER (Strict Journey Step 1)
// ==========================================
exports.acceptLoanOffer = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { applicationId } = req.params;
    const videoUrl = req.body?.video_url || req.body?.videoUrl;

    if (!applicationId) {
      return errorResponse(res, 'Application ID is required', 400);
    }

    if (!videoUrl) {
      return errorResponse(
        res,
        'Video declaration is required. Upload your video and accept the offer in one step.',
        400,
        [{ path: 'video_url', msg: 'Video declaration URL is required' }]
      );
    }

    const result = await offerService.acceptOffer(applicationId, userId, videoUrl);

    await clearCache(userId);

    return successResponse(res, 'Loan offer accepted', result);

  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    if (error.message.includes('Cannot accept')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// ðŸ”µ UPLOAD VIDEO DECLARATION (Strict Journey Step 2)
// ==========================================
exports.uploadVideoDeclaration = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { applicationId } = req.params;

    // Video URL from S3 multer upload or validated body URL
    let videoUrl = req.file ? req.file.path : req.body.videoUrl;

    if (!videoUrl) {
      return errorResponse(res, 'Video file or video URL is required', 400);
    }

    if (!req.file && typeof videoUrl === 'string') {
      try {
        const s3Service = require('../../../services/infra/s3Service');
        s3Service.validateOwnedStorageUrl(videoUrl);
        const urlObj = new URL(videoUrl);
        const blockList = ['localhost', '127.0.0.1', '0.0.0.0'];
        if (blockList.includes(urlObj.hostname)) {
          console.warn(`[Security:BlockedURL] User ${userId} attempted blocked video host: ${videoUrl}`);
          return errorResponse(res, 'Invalid video source.', 400);
        }
      } catch (e) {
        return errorResponse(res, e.message || 'Invalid video URL format', 400);
      }
    }

    const result = await loanService.uploadVideoDeclaration(userId, applicationId, videoUrl);

    await Promise.all([
      clearCache(userId),
      clearApplicationStakeholderCaches(applicationId),
    ]);
    clearApplicationDetailCache(applicationId);

    return successResponse(res, 'Video declaration submitted', result);

  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    if (error.message.includes('Cannot upload') || error.message.includes('required')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// ðŸ“‹ GET VIDEO DECLARATION STATUS (Customer Portal)
// ==========================================
exports.getVideoDeclarationStatus = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { applicationId } = req.params;

    const result = await loanService.getVideoDeclarationStatus(userId, applicationId);
    return successResponse(res, 'Video declaration status fetched', result);
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

// ==========================================
// ðŸ”„ GET RE-APPLICATION DATA (Returning Users)
// ==========================================
exports.getReapplicationData = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await loanService.getReapplicationData(userId);
    return successResponse(res, 'Re-application data fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

/**
 * GET Operations Analytics for Admin
 * GET /api/loan/admin/analytics/operations
 */
exports.getOperationsAnalytics = async (req, res) => {
  try {
    const { startDate, endDate, status, state, amountMin, amountMax } = req.query;
    
    const advancedFilters = { status, state, amountMin, amountMax };
    const metrics = await analyticsService.getOperationsMetrics(startDate, endDate, advancedFilters);

    return successResponse(res, 'Operations analytics fetched', {
      metrics,
    });
  } catch (error) {
    return serverError(res, error);
  }
};

/**
 * GET Portfolio Health Snapshot
 * GET /api/loan/admin/analytics/portfolio
 * Shows: Disbursed vs Collected vs Outstanding with customer breakdown
 */
exports.getPortfolioSnapshot = async (req, res) => {
  try {
    const filters = {
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      search: req.query.search,
      status: req.query.status,
      dpdBucket: req.query.dpdBucket,
      minAmount: req.query.minAmount,
      maxAmount: req.query.maxAmount,
      page: req.query.page || 1,
      limit: req.query.limit || 20
    };

    const data = await analyticsService.getPortfolioSnapshot(filters);
    return successResponse(res, 'Portfolio snapshot fetched', data);
  } catch (error) {
    return serverError(res, error);
  }
};

/**
 * Export Portfolio to CSV
 * GET /api/loan/admin/analytics/portfolio/export
 */
exports.exportPortfolioCSV = async (req, res) => {
  try {
    const filters = {
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      search: req.query.search,
      status: req.query.status,
      dpdBucket: req.query.dpdBucket,
      minAmount: req.query.minAmount,
      maxAmount: req.query.maxAmount
    };

    const data = await analyticsService.getPortfolioExportData(filters);

    if (!data || data.length === 0) {
      return errorResponse(res, 'No data to export', 404);
    }

    // Convert to CSV
    const headers = Object.keys(data[0]);
    const csvRows = [];
    csvRows.push(headers.join(','));

    for (const row of data) {
      const values = headers.map(header => {
        const val = row[header];
        const escaped = ('' + (val || '')).replace(/"/g, '""');
        return `"${escaped}"`;
      });
      csvRows.push(values.join(','));
    }

    const csvContent = csvRows.join('\n');
    const filename = `portfolio_export_${new Date().toISOString().split('T')[0]}.csv`;

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
    return res.status(200).send(csvContent);
  } catch (error) {
    return serverError(res, error);
  }
};
