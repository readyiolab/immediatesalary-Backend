const express = require('express');
const router = express.Router();
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');
const employeeReferralLinkService = require('../services/employeeReferralLinkService');

/**
 * POST /api/v1/public/referral/click
 * Back-compat click from long /login?utm_* URLs.
 * Body: { campaignSlug, sessionKey }
 */
router.post('/click', async (req, res) => {
  try {
    const data = await employeeReferralLinkService.recordPublicReferralClick(
      req.body?.campaignSlug || req.body?.utm_campaign || req.body?.slug,
      req.body?.sessionKey
    );
    return successResponse(res, 'Referral click recorded', data);
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 404) {
      return errorResponse(res, error.message || 'Referral link not found', error.statusCode);
    }
    return serverError(res, error);
  }
});

/**
 * GET /api/v1/public/referral/:slug?sessionKey=
 * Resolve short referral link → record click → login redirect with UTM.
 */
router.get('/:slug', async (req, res) => {
  try {
    const data = await employeeReferralLinkService.resolveReferralSlug(
      req.params.slug,
      req.query.sessionKey || req.headers['x-referral-session'] || ''
    );
    return successResponse(res, 'Referral link resolved', data);
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 404) {
      return errorResponse(res, error.message || 'Referral link not found', error.statusCode);
    }
    return serverError(res, error);
  }
});

module.exports = router;
