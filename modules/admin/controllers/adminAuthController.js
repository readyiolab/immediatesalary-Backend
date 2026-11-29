const {
  adminAuthService,
  axios,
  db,
  documentController,
  ledgerService,
  kycService,
  successResponse,
  createdResponse,
  errorResponse,
  serverError,
  getClientIpAddress,
  sanitizeSearchQuery,
  setAdminAuthCookies,
  clearAdminAuthCookies,
  clearAuthCookies,
  resolveAdminRefreshToken,
  authService,
  loanService,
  clearCache,
  resolveAdminRoleId,
  isUnrestrictedAdminView,
  customerHistoryService,
  creditAllocationService,
  creditManagerReportService,
  hideCustomerMobile,
  canDownloadMis,
  canFillApplication,
  maskCustomerMobileFields,
  staffRole,
  resolveApplicationRef,
  sendServiceError,
  assertStaffAppAccess
} = require('./adminControllerShared');
const staffAuthFlow = require('../services/auth/staffAuthFlow');
const staffSecurity = require('../services/auth/staffSecurityService');

// ==========================================
// ADMIN REGISTRATION - Email/Password
// ==========================================
exports.adminRegisterWithPassword = async (req, res) => {
  try {
    const { email, password, fullName, mobile } = req.body;
    const result = await adminAuthService.adminRegisterWithPassword(email, password, fullName, mobile);

    return successResponse(res, 'Admin registered successfully', result);
  } catch (error) {
    if (error.message.includes('already exists')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// ADMIN LOGIN - Email/Password
// ==========================================
exports.adminLoginWithPassword = async (req, res) => {
  try {
    const { email, password } = req.body;
    const result = await adminAuthService.adminLoginWithPassword(email, password, req);

    if (result.step && result.step !== 'authenticated') {
      return successResponse(res, 'Additional verification required', {
        step: result.step,
        enrollmentToken: result.enrollmentToken,
        challengeToken: result.challengeToken,
        methods: result.methods,
      });
    }

    clearAuthCookies(res);
    setAdminAuthCookies(res, result.accessToken, result.refreshToken);

    return successResponse(res, 'Admin login successful', {
      step: 'authenticated',
      admin: result.admin,
      expiresIn: result.expiresIn,
      ...(result.recoveryCodes ? { recoveryCodes: result.recoveryCodes } : {}),
    });
  } catch (error) {
    if (error.message.includes('Incorrect email') || error.message.includes('inactive') || error.message.includes('Password is not set')) {
      const status = error.message.includes('inactive') ? 403 : 401;
      return errorResponse(res, error.message, status);
    }
    return serverError(res, error);
  }
};

function challengeToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return req.body?.enrollmentToken || req.body?.challengeToken || '';
}

exports.adminStart2FAEnrollment = async (req, res) => {
  try {
    const data = await staffAuthFlow.startEnrollment(challengeToken(req));
    return successResponse(res, 'Scan the authenticator code', data);
  } catch (error) {
    return errorResponse(res, error.message || 'Could not start setup', error.status || 400);
  }
};

exports.adminConfirm2FAEnrollment = async (req, res) => {
  try {
    const result = await staffAuthFlow.confirmEnrollment(challengeToken(req), req.body?.code, req);
    clearAuthCookies(res);
    setAdminAuthCookies(res, result.accessToken, result.refreshToken);
    return successResponse(res, 'Authenticator enabled', {
      step: 'authenticated',
      admin: result.admin,
      expiresIn: result.expiresIn,
      recoveryCodes: result.recoveryCodes,
    });
  } catch (error) {
    return errorResponse(res, error.message || 'Could not confirm setup', error.status || 400);
  }
};

exports.adminVerify2FALogin = async (req, res) => {
  try {
    const result = await staffAuthFlow.verifySecondFactor(
      challengeToken(req),
      req.body?.code,
      req.body?.method || 'totp',
      req
    );
    clearAuthCookies(res);
    setAdminAuthCookies(res, result.accessToken, result.refreshToken);
    return successResponse(res, 'Admin login successful', {
      step: 'authenticated',
      admin: result.admin,
      expiresIn: result.expiresIn,
    });
  } catch (error) {
    return errorResponse(res, error.message || 'Verification failed', error.status || 401);
  }
};

exports.adminSend2FAEmailOtp = async (req, res) => {
  try {
    const data = await staffAuthFlow.sendLoginEmailOtp(challengeToken(req));
    return successResponse(res, 'Email code sent', data);
  } catch (error) {
    return errorResponse(res, error.message || 'Could not send email code', error.status || 400);
  }
};

// ==========================================
// ADMIN LOGOUT
// ==========================================
exports.adminLogout = async (req, res) => {
  try {
    const refreshToken = resolveAdminRefreshToken(req);
    if (refreshToken) {
      await authService.logout(refreshToken);
      try {
        const decoded = require('../../../utils/auth/jwtHelper').verifyRefreshToken(refreshToken);
        if (decoded?.sessionId && decoded?.userId) {
          await staffSecurity.revokeSession(decoded.userId, decoded.sessionId, 'logout');
          const ctx = await staffSecurity.contextFromRequest(req);
          await staffSecurity.recordAudit({
            ...ctx,
            adminId: decoded.userId,
            roleCode: req.user?.role_code || req.user?.role,
            eventType: 'LOGOUT',
            outcome: 'success',
            sessionRef: staffSecurity.hashValue(decoded.sessionId),
          });
        }
      } catch {
        /* audit is best-effort on logout */
      }
    }
    clearAdminAuthCookies(res);
    clearAuthCookies(res);
    return successResponse(res, 'Admin logout successful');
  } catch (error) {
    clearAdminAuthCookies(res);
    return serverError(res, error);
  }
};

exports.adminRefreshToken = async (req, res) => {
  try {
    const refreshToken = resolveAdminRefreshToken(req);
    if (!refreshToken) {
      return errorResponse(res, 'Admin session expired. Please log in again.', 401);
    }

    const result = await authService.refreshToken(refreshToken);
    clearAuthCookies(res);
    setAdminAuthCookies(res, result.accessToken, result.refreshToken);

    return successResponse(res, 'Token refreshed', { expiresIn: result.expiresIn });
  } catch (error) {
    clearAdminAuthCookies(res);
    const superseded = /elsewhere|compromised|expired/i.test(error.message || '');
    if (superseded) {
      return errorResponse(res, error.message, 401, { code: 'SESSION_SUPERSEDED' });
    }
    return errorResponse(res, error.message || 'Invalid refresh token', 401);
  }
};

// ==========================================
// CHANGE ADMIN PASSWORD
// ==========================================
exports.changeAdminPassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const adminId = req.user.id;

    await adminAuthService.changeAdminPassword(adminId, currentPassword, newPassword);
    const ctx = await staffSecurity.contextFromRequest(req);
    await staffSecurity.recordAudit({
      ...ctx,
      adminId,
      roleCode: req.user?.role_code || req.user?.role,
      eventType: 'PASSWORD_CHANGED',
      outcome: 'success',
      authMethod: 'password',
    });

    return successResponse(res, 'Password changed successfully');
  } catch (error) {
    if (error.message.includes('incorrect') || error.message.includes('not found') || error.message.includes('not set')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// SET ADMIN PASSWORD (First Time)
// ==========================================
exports.setAdminPassword = async (req, res) => {
  try {
    const { newPassword } = req.body;
    const adminId = req.user.id;

    await adminAuthService.setAdminPassword(adminId, newPassword);
    const ctx = await staffSecurity.contextFromRequest(req);
    await staffSecurity.recordAudit({
      ...ctx,
      adminId,
      roleCode: req.user?.role_code || req.user?.role,
      eventType: 'PASSWORD_RESET',
      outcome: 'success',
      authMethod: 'password',
    });

    return successResponse(res, 'Password set successfully');
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};
