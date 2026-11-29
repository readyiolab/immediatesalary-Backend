const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');
const { invalidateAdminStatusCache } = require('../../../middleware/authMiddleware');
const staffAuthFlow = require('../services/auth/staffAuthFlow');
const staffSecurity = require('../services/auth/staffSecurityService');
const staffAuditQuery = require('../services/auth/staffAuditQuery');

async function canReadSecurityAudit(req) {
  const role = String(req.user?.role_code || req.user?.role || '').toLowerCase();
  if (role === 'super_admin') return true;
  const perms = req.user?.permissions || [];
  return perms.some((perm) => perm.permission_code === 'admin.security_audit' && Number(perm.can_view) === 1);
}

exports.admin2FAStatus = async (req, res) => {
  try {
    const row = await db.query(
      `SELECT a.two_factor_enabled, COALESCE(r.role_code, a.role) AS role_code, a.role_id
       FROM ${TABLES.ADMINS} a LEFT JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?`,
      [req.user.id]
    );
    const policy = await staffSecurity.loadPolicy(row?.role_id, row?.role_code);
    return successResponse(res, 'Security status', {
      twoFactorEnabled: Number(row?.two_factor_enabled) === 1,
      enforcement: policy.enforcement,
      allowEmailOtp: staffSecurity.allowEmailOtp(policy, row?.role_code),
    });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.adminDisable2FA = async (req, res) => {
  try {
    const data = await staffAuthFlow.disableOwn2FA(req.user.id, req.body?.password, req.body?.code, req);
    return successResponse(res, 'Authenticator disabled', data);
  } catch (error) {
    return errorResponse(res, error.message, error.status || 400);
  }
};

exports.adminListOwnSessions = async (req, res) => {
  try {
    const sessions = await staffAuditQuery.listSessions(req.user.id);
    return successResponse(res, 'Sessions', { sessions });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.adminRevokeOwnSession = async (req, res) => {
  try {
    await staffSecurity.revokeSession(req.user.id, req.params.sessionId, 'self_revoke');
    const ctx = await staffSecurity.contextFromRequest(req);
    await staffSecurity.recordAudit({
      ...ctx,
      adminId: req.user.id,
      roleCode: req.user.role_code || req.user.role,
      eventType: 'SESSION_REVOKED',
      outcome: 'revoked',
      sessionRef: staffSecurity.hashValue(req.params.sessionId),
      reason: 'self_revoke',
    });
    return successResponse(res, 'Session revoked');
  } catch (error) {
    return serverError(res, error);
  }
};

exports.adminSecurityAudit = async (req, res) => {
  try {
    if (!(await canReadSecurityAudit(req))) return errorResponse(res, 'You cannot view login audit', 403);
    return successResponse(res, 'Login audit', await staffAuditQuery.searchEvents(req.query || {}));
  } catch (error) {
    return serverError(res, error);
  }
};

exports.adminSecuritySummary = async (req, res) => {
  try {
    if (!(await canReadSecurityAudit(req))) return errorResponse(res, 'You cannot view login audit', 403);
    return successResponse(res, 'Login summary', await staffAuditQuery.summary());
  } catch (error) {
    return serverError(res, error);
  }
};

exports.adminSecurityEvent = async (req, res) => {
  try {
    if (!(await canReadSecurityAudit(req))) return errorResponse(res, 'You cannot view login audit', 403);
    const event = await staffAuditQuery.eventDetail(req.params.id);
    if (!event) return errorResponse(res, 'Event not found', 404);
    return successResponse(res, 'Audit event', { event });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.adminSecuritySessions = async (req, res) => {
  try {
    if (!(await canReadSecurityAudit(req))) return errorResponse(res, 'You cannot view sessions', 403);
    const sessions = await staffAuditQuery.listSessions(req.query.adminId || null);
    return successResponse(res, 'Active sessions', { sessions });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.adminSecurityRevokeSession = async (req, res) => {
  try {
    if (!(await canReadSecurityAudit(req))) return errorResponse(res, 'You cannot revoke sessions', 403);
    const row = await db.query(
      `SELECT admin_id FROM ${TABLES.ADMIN_SESSIONS} WHERE session_id = ?`,
      [req.params.sessionId]
    );
    if (!row) return errorResponse(res, 'Session not found', 404);
    await staffSecurity.revokeSession(row.admin_id, req.params.sessionId, req.body?.reason || 'admin_revoke');
    const ctx = await staffSecurity.contextFromRequest(req);
    await staffSecurity.recordAudit({
      ...ctx,
      adminId: row.admin_id,
      roleCode: req.user.role_code || req.user.role,
      eventType: 'SESSION_REVOKED',
      outcome: 'revoked',
      adminAction: 'revoke_session',
      reason: req.body?.reason || 'admin_revoke',
      sessionRef: staffSecurity.hashValue(req.params.sessionId),
    });
    return successResponse(res, 'Session revoked');
  } catch (error) {
    return serverError(res, error);
  }
};

exports.adminSecuritySuspend = async (req, res) => {
  try {
    if (String(req.user?.role_code || req.user?.role || '').toLowerCase() !== 'super_admin') {
      return errorResponse(res, 'Super admin access required', 403);
    }
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 8) return errorResponse(res, 'A reason of at least 8 characters is required', 400);
    await db.update(TABLES.ADMINS, { status: 'inactive' }, 'id = ?', [req.params.adminId]);
    invalidateAdminStatusCache(req.params.adminId);
    await staffSecurity.revokeAllAdminSessions(Number(req.params.adminId), 'account_suspended');
    const ctx = await staffSecurity.contextFromRequest(req);
    await staffSecurity.recordAudit({
      ...ctx,
      adminId: Number(req.params.adminId),
      roleCode: req.user.role_code || req.user.role,
      eventType: 'ADMIN_SECURITY_ACTION',
      outcome: 'blocked',
      adminAction: 'suspend_account',
      reason,
    });
    return successResponse(res, 'Account suspended');
  } catch (error) {
    return serverError(res, error);
  }
};

exports.adminSecurityPolicies = async (req, res) => {
  try {
    if (!(await canReadSecurityAudit(req))) return errorResponse(res, 'You cannot view 2FA policy', 403);
    return successResponse(res, '2FA policies', { policies: await staffAuditQuery.listPolicies() });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.adminUpdateSecurityPolicy = async (req, res) => {
  try {
    const role = await db.query('SELECT id, role_code FROM tbl_roles WHERE id = ?', [req.params.roleId]);
    if (!role) return errorResponse(res, 'Role not found', 404);
    staffSecurity.assertPolicyChange(req.user.role_code || req.user.role, role.role_code, req.body?.enforcement);
    await db.update(TABLES.ROLE_2FA_POLICIES, {
      enforcement: req.body.enforcement === 'optional' ? 'optional' : 'required',
      allow_email_otp: staffSecurity.PRIVILEGED_ROLES.has(role.role_code) ? 0 : (req.body.allowEmailOtp ? 1 : 0),
      grace_until: req.body.graceUntil || null,
      updated_by_admin_id: req.user.id,
    }, 'role_id = ?', [role.id]);
    const ctx = await staffSecurity.contextFromRequest(req);
    await staffSecurity.recordAudit({
      ...ctx,
      adminId: req.user.id,
      roleCode: role.role_code,
      eventType: 'ADMIN_SECURITY_ACTION',
      outcome: 'success',
      adminAction: 'update_2fa_policy',
      reason: `enforcement=${req.body.enforcement}`,
    });
    return successResponse(res, 'Policy updated');
  } catch (error) {
    return errorResponse(res, error.message, error.status || 400);
  }
};

exports.adminResetStaff2FA = async (req, res) => {
  try {
    const data = await staffAuthFlow.resetStaff2FA(
      req.user,
      req.params.adminId,
      req.body?.reason,
      req.body?.code,
      req
    );
    return successResponse(res, 'Authenticator reset', data);
  } catch (error) {
    return errorResponse(res, error.message, error.status || 400);
  }
};
