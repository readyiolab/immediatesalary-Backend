const disbursalSheetService = require('../services/disbursement/disbursalSheetService');
const bulkPunchService = require('../services/disbursement/bulkPunchService');
const {
  successResponse,
  errorResponse,
  serverError,
  getClientIpAddress,
} = require('../../../utils/common/helpers');
const { clearCache } = require('../../../middleware/cacheMiddleware');

exports.listEligible = async (req, res) => {
  try {
    const data = await disbursalSheetService.listEligible(req.query, req.user.id);
    return successResponse(res, 'Eligible disbursal leads', data);
  } catch (error) {
    if (error.statusCode === 403) return errorResponse(res, error.message, 403);
    return serverError(res, error);
  }
};

exports.listSheet = async (req, res) => {
  try {
    const data = await disbursalSheetService.listSheet(req.query, req.user.id);
    return successResponse(res, 'Disbursal sheet', data);
  } catch (error) {
    if (error.statusCode === 403) return errorResponse(res, error.message, 403);
    return serverError(res, error);
  }
};

exports.listBatches = async (req, res) => {
  try {
    const batches = await disbursalSheetService.listBatches(req.user.id);
    return successResponse(res, 'Disbursal batches', { batches });
  } catch (error) {
    if (error.statusCode === 403) return errorResponse(res, error.message, 403);
    return serverError(res, error);
  }
};

exports.moveToSheet = async (req, res) => {
  try {
    const { applicationIds } = req.body || {};
    const ipAddress = getClientIpAddress(req);
    const result = await disbursalSheetService.moveToSheet(applicationIds, req.user.id, ipAddress);
    await clearCache(req.user.id);
    return successResponse(res, 'Moved to disbursal sheet', result);
  } catch (error) {
    if (error.statusCode === 403) return errorResponse(res, error.message, 403);
    if (error.message) return errorResponse(res, error.message, 400);
    return serverError(res, error);
  }
};

exports.updatePayoutCase = async (req, res) => {
  try {
    const result = await disbursalSheetService.updatePayoutCase(
      req.params.applicationId,
      req.body?.action,
      req.body?.reason,
      req.user.id,
      getClientIpAddress(req),
      req.body?.accountTeamVerified === true
    );
    await clearCache(req.user.id);
    return successResponse(res, 'Payout case updated', result);
  } catch (error) {
    if (error.statusCode === 403) return errorResponse(res, error.message, 403);
    if (error.message) return errorResponse(res, error.message, 400);
    return serverError(res, error);
  }
};

exports.exportBatch = async (req, res) => {
  try {
    const ipAddress = getClientIpAddress(req);
    const { buffer, fileName } = await disbursalSheetService.exportLatestDraftOrBatch(
      req.params.batchId,
      req.user.id,
      ipAddress
    );
    await clearCache(req.user.id);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.send(buffer);
  } catch (error) {
    if (error.statusCode === 403) return errorResponse(res, error.message, 403);
    if (error.message) return errorResponse(res, error.message, 400);
    return serverError(res, error);
  }
};

exports.exportSelected = async (req, res) => {
  try {
    const ipAddress = getClientIpAddress(req);
    const { buffer, fileName } = await disbursalSheetService.exportSelected(
      req.body?.disbursementIds,
      req.user.id,
      ipAddress
    );
    await clearCache(req.user.id);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.send(buffer);
  } catch (error) {
    if (error.statusCode === 403) return errorResponse(res, error.message, 403);
    if (error.message) return errorResponse(res, error.message, 400);
    return serverError(res, error);
  }
};

exports.exportMis = async (req, res) => {
  try {
    const { csv, filename } = await disbursalSheetService.exportMis(req.query, req.user.id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(csv);
  } catch (error) {
    if (error.statusCode === 403) return errorResponse(res, error.message, 403);
    if (error.message) return errorResponse(res, error.message, 400);
    return serverError(res, error);
  }
};

function bulkError(res, error) {
  const status = error.statusCode;
  if (status === 400 || status === 403 || status === 404) {
    return errorResponse(res, error.message, status, error.details || null);
  }
  return serverError(res, error);
}

exports.validateBulkPunch = async (req, res) => {
  try {
    const data = await bulkPunchService.validate(req.body?.items, req.user.id);
    return successResponse(res, 'Bulk punch validation', data);
  } catch (error) {
    return bulkError(res, error);
  }
};

exports.createBulkPunch = async (req, res) => {
  try {
    const data = await bulkPunchService.create(req.body?.items, req.user.id, {
      idempotencyKey: req.body?.idempotencyKey || req.get('Idempotency-Key') || null,
      submitValidOnly: req.body?.submitValidOnly === true,
      ipAddress: getClientIpAddress(req),
    });
    return successResponse(res, 'Bulk punch batch created', data);
  } catch (error) {
    return bulkError(res, error);
  }
};

exports.getBulkPunch = async (req, res) => {
  try {
    const data = await bulkPunchService.getBatch(req.params.batchId, req.user.id);
    return successResponse(res, 'Bulk punch batch', data);
  } catch (error) {
    return bulkError(res, error);
  }
};

exports.getBulkPunchItems = async (req, res) => {
  try {
    const data = await bulkPunchService.getItems(req.params.batchId, req.user.id, req.query);
    return successResponse(res, 'Bulk punch items', data);
  } catch (error) {
    return bulkError(res, error);
  }
};

exports.retryBulkPunch = async (req, res) => {
  try {
    const data = await bulkPunchService.retryFailed(req.params.batchId, req.user.id, req.body?.items, {
      idempotencyKey: req.body?.idempotencyKey || null,
      submitValidOnly: req.body?.submitValidOnly !== false,
      ipAddress: getClientIpAddress(req),
    });
    return successResponse(res, 'Bulk punch retry batch created', data);
  } catch (error) {
    return bulkError(res, error);
  }
};

exports.cancelBulkPunch = async (req, res) => {
  try {
    const data = await bulkPunchService.cancel(req.params.batchId, req.user.id);
    return successResponse(res, 'Bulk punch batch updated', data);
  } catch (error) {
    return bulkError(res, error);
  }
};

exports.punch = async (req, res) => {
  try {
    const ipAddress = getClientIpAddress(req);
    const result = await disbursalSheetService.punch(
      parseInt(req.params.disbursementId, 10),
      req.user.id,
      req.body || {},
      ipAddress
    );
    await clearCache(req.user.id);
    return successResponse(res, 'Disbursal punched', result);
  } catch (error) {
    if (error.statusCode === 403) return errorResponse(res, error.message, 403);
    if (error.message) return errorResponse(res, error.message, 400);
    return serverError(res, error);
  }
};

exports.fail = async (req, res) => {
  try {
    const ipAddress = getClientIpAddress(req);
    const result = await disbursalSheetService.fail(
      parseInt(req.params.disbursementId, 10),
      req.user.id,
      req.body?.reason || req.body?.remark,
      ipAddress
    );
    await clearCache(req.user.id);
    return successResponse(res, 'Disbursal marked failed', result);
  } catch (error) {
    if (error.statusCode === 403) return errorResponse(res, error.message, 403);
    if (error.message) return errorResponse(res, error.message, 400);
    return serverError(res, error);
  }
};
