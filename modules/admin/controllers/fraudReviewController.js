const fraudDetectionService = require('../../../services/fraud/fraudDetectionService');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');

/**
 * Admin fraud review queue + case fraud bundle.
 */
exports.listFraudAssessments = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 50;
    const offset = parseInt(req.query.offset, 10) || 0;
    const rows = await fraudDetectionService.listOpenAssessments({ limit, offset });
    return successResponse(res, 'Open fraud assessments', { items: rows, limit, offset });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.clearFraudAssessment = async (req, res) => {
  try {
    const assessmentId = parseInt(req.params.assessmentId, 10);
    if (!assessmentId) return errorResponse(res, 'assessmentId required', 400);
    const remark = req.body?.remark || req.body?.clear_remark || '';
    const adminId = req.user?.userId || req.user?.id || req.admin?.id;
    const result = await fraudDetectionService.clearAssessment(assessmentId, adminId, remark);
    return successResponse(res, 'Fraud assessment cleared', result);
  } catch (error) {
    if (error.message?.includes('not found')) return errorResponse(res, error.message, 404);
    return serverError(res, error);
  }
};

exports.reviewFraudAssessment = async (req, res) => {
  try {
    const assessmentId = parseInt(req.params.assessmentId, 10);
    if (!assessmentId) return errorResponse(res, 'assessmentId required', 400);
    const adminId = req.user?.userId || req.user?.id || req.admin?.id;
    const result = await fraudDetectionService.reviewAssessment(assessmentId, adminId, {
      action: req.body?.action || 'note',
      disposition: req.body?.disposition || null,
      remark: req.body?.remark || req.body?.clear_remark || '',
    });
    return successResponse(res, 'Fraud assessment reviewed', result);
  } catch (error) {
    if (error.message?.includes('not found')) return errorResponse(res, error.message, 404);
    return serverError(res, error);
  }
};

exports.getApplicationFraudAssessments = async (req, res) => {
  try {
    const applicationId = await resolveApplicationRef(req.params.applicationId);
    if (!applicationId) return errorResponse(res, 'applicationId required', 400);
    const bundle = await fraudDetectionService.getApplicationFraudBundle(applicationId);
    return successResponse(res, 'Application fraud bundle', bundle);
  } catch (error) {
    if (error.message?.includes('not found') || error.message?.includes('Application')) {
      return errorResponse(res, error.message || 'Application not found', 404);
    }
    return serverError(res, error);
  }
};

exports.rerunApplicationFraud = async (req, res) => {
  try {
    const applicationId = await resolveApplicationRef(req.params.applicationId);
    if (!applicationId) return errorResponse(res, 'applicationId required', 400);
    const db = require('../../../config/database');
    const TABLES = require('../../../config/tables');
    const app = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
    if (!app) return errorResponse(res, 'Application not found', 404);
    const result = await fraudDetectionService.evaluate({
      userId: app.user_id,
      loanApplicationId: applicationId,
      stage: 'manual',
      context: {
        dualPan: Boolean(req.body?.dualPan),
        dobMismatch: Boolean(req.body?.dobMismatch),
        multiPhone: Boolean(req.body?.multiPhone),
        multiEmail: Boolean(req.body?.multiEmail),
        multiName: Boolean(req.body?.multiName),
        bureauPans: req.body?.bureauPans || [],
        bureauDobs: req.body?.bureauDobs || [],
        bureauPhones: req.body?.bureauPhones || [],
        bureauEmails: req.body?.bureauEmails || [],
        bureauNames: req.body?.bureauNames || [],
        aadhaarDob: req.body?.aadhaarDob || null,
      },
    });
    const bundle = await fraudDetectionService.getApplicationFraudBundle(applicationId);
    return successResponse(res, 'Fraud check re-run', { result, bundle });
  } catch (error) {
    if (error.message?.includes('not found') || error.message?.includes('Application')) {
      return errorResponse(res, error.message || 'Application not found', 404);
    }
    return serverError(res, error);
  }
};
