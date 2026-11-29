const express = require('express');
const router = express.Router();
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');
const cmShareLinkService = require('../services/allocation/cmShareLinkService');

/**
 * GET /api/v1/public/share/:code
 * Resolve CM short share code → login redirect path with UTM.
 */
router.get('/:code', async (req, res) => {
  try {
    const data = await cmShareLinkService.resolveShareCode(req.params.code);
    return successResponse(res, 'Share link resolved', data);
  } catch (error) {
    if (error.statusCode === 404) {
      return errorResponse(res, error.message || 'Share link not found', 404);
    }
    return serverError(res, error);
  }
});

module.exports = router;
