const db = require('../../../config/database');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');
const {
  assessEligibility,
  getEligibility,
  approveException,
} = require('../services/loanEligibilityEngine');

const EXCEPTION_ROLES = ['credit_manager', 'underwriter', 'admin', 'super_admin'];

async function resolveAdminRole(adminId) {
  const admin = await db.query(
    `SELECT r.role_code, r.role_name
     FROM tbl_admins a
     JOIN tbl_roles r ON a.role_id = r.id
     WHERE a.id = ?`,
    [adminId]
  );
  return admin;
}

exports.assess = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const result = await assessEligibility(applicationId, {
      assessedBy: req.user?.id || null,
    });
    return successResponse(res, 'Eligibility assessed', result);
  } catch (error) {
    const msg = String(error.message || '');
    if (msg.includes('not found')) return errorResponse(res, error.message, 404);
    if (error.statusCode === 400 || msg.includes('Invalid interest')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.get = async (req, res) => {
  try {
    const { applicationId } = req.params;
    const data = await getEligibility(applicationId);
    return successResponse(res, 'Eligibility fetched', data);
  } catch (error) {
    const msg = String(error.message || '');
    if (msg.includes('not found')) return errorResponse(res, error.message, 404);
    return serverError(res, error);
  }
};

exports.exception = async (req, res) => {
  try {
    const adminId = req.user.id;
    const admin = await resolveAdminRole(adminId);
    const roleCode = admin?.role_code || req.user.role_code || req.user.role;

    if (!EXCEPTION_ROLES.includes(String(roleCode || '').toLowerCase())) {
      return errorResponse(
        res,
        `Permission denied: Credit Manager or above required. You are: ${admin?.role_name || roleCode}`,
        403
      );
    }

    const { applicationId } = req.params;
    const result = await approveException(applicationId, {
      overrideAmount: req.body.override_amount,
      justification: req.body.justification,
      adminId,
    });
    return successResponse(res, 'Exception approved', result);
  } catch (error) {
    const msg = String(error.message || '');
    if (msg.includes('not found')) return errorResponse(res, error.message, 404);
    if (error.statusCode === 400 || msg.includes('Justification') || msg.includes('override')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};
