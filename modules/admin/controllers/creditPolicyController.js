const creditPolicyService = require('../../loan/services/credit-policy/creditPolicyService');
const reloanService = require('../../loan/services/application/reloanService');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');

const assertCreditOpsAdmin = (req) => {
  const role = String(req.admin?.role || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
  if (!['super_admin', 'operations_manager'].includes(role)) {
    const err = new Error('Only Super Admin or Operations Manager can perform this action');
    err.statusCode = 403;
    throw err;
  }
};

exports.getCreditPolicySettings = async (req, res) => {
  try {
    const data = await creditPolicyService.getPolicySettingsForAdmin();
    return successResponse(res, 'Credit policy settings fetched', data);
  } catch (e) {
    return serverError(res, e);
  }
};

exports.updateCreditPolicySettings = async (req, res) => {
  try {
    const { settings } = req.body;
    if (!Array.isArray(settings)) {
      return errorResponse(res, 'settings array required', 400);
    }
    const result = await creditPolicyService.updatePolicySettings(
      settings,
      req.admin?.id,
      req.ip
    );
    return successResponse(res, 'Credit policy updated', result);
  } catch (e) {
    return serverError(res, e);
  }
};

exports.getUserCreditPolicy = async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    if (!userId) return errorResponse(res, 'Invalid user id', 400);
    const data = await creditPolicyService.getAdminUserCreditView(userId);
    return successResponse(res, 'User credit policy fetched', data);
  } catch (e) {
    if (e.statusCode === 403) return errorResponse(res, e.message, 403);
    return serverError(res, e);
  }
};

exports.clearUserCoolOff = async (req, res) => {
  try {
    assertCreditOpsAdmin(req);
    const userId = parseInt(req.params.userId, 10);
    const { note } = req.body || {};
    const data = await creditPolicyService.adminClearCoolOff(userId, req.admin?.id, note);
    return successResponse(res, 'Cool-off cleared — customer may re-apply', data);
  } catch (e) {
    if (e.statusCode === 403 || e.statusCode === 409) return errorResponse(res, e.message, e.statusCode);
    return serverError(res, e);
  }
};

exports.startUserReloan = async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    if (!userId) return errorResponse(res, 'Invalid user id', 400);
    const data = await reloanService.startReloan(userId, { initiatedBy: 'credit_manager' });
    return successResponse(res, 'Reloan started. Account Aggregator link sent to the customer.', data);
  } catch (e) {
    if (e.statusCode) return errorResponse(res, e.message, e.statusCode);
    return serverError(res, e);
  }
};

exports.getUserReloanStatus = async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    if (!userId) return errorResponse(res, 'Invalid user id', 400);
    const data = await reloanService.getReloanStatus(userId);
    return successResponse(res, 'Reloan status', data);
  } catch (e) {
    return serverError(res, e);
  }
};

exports.restoreUserCreditEligibility = async (req, res) => {
  try {
    assertCreditOpsAdmin(req);
    const userId = parseInt(req.params.userId, 10);
    const { note } = req.body || {};
    const data = await creditPolicyService.adminRestoreEligibility(userId, req.admin?.id, note);
    return successResponse(res, 'Credit eligibility restored', data);
  } catch (e) {
    if (e.statusCode === 403 || e.statusCode === 409) return errorResponse(res, e.message, e.statusCode);
    return serverError(res, e);
  }
};
