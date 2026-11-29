const authService = require('../services/authService');
const {
  successResponse,
  createdResponse,
  errorResponse,
  serverError,
  maskMobile,
  maskEmail
} = require('../../../utils/common/helpers');
const {
  setAuthCookies,
  clearAuthCookies,
  clearAdminAuthCookies,
} = require('../../../utils/auth/cookieHelper');
const { resolveCustomerRefreshToken } = require('../../../utils/auth/authCookieResolver');
const { logUserActivity } = require('../../../utils/notification/activityLogger');
const { clearCache } = require('../../../middleware/cacheMiddleware');

const SMS_UNAVAILABLE_PAYLOAD = { code: 'SMS_UNAVAILABLE', fallback: 'email' };

function isSmsUnavailableMessage(msg = '') {
  return (
    msg === authService.SMS_OTP_UNAVAILABLE ||
    (/temporarily unavailable/i.test(msg) && /login or register with email/i.test(msg))
  );
}

/** Customer user id for staff-assisted personal-email flows. */
function resolvePersonalEmailUserId(req) {
  const targetUserId = req.body?.targetUserId || req.query?.targetUserId;
  if (req.user?.isAdmin && targetUserId) {
    // Validate role for assisted mode (consistent with authMiddleware IDOR fix)
    const assistedRoles = ['super_admin', 'admin', 'telecaller'];
    if (!assistedRoles.includes(req.user.role || req.admin?.role)) {
      throw new Error('Your role does not permit assisted mode');
    }
    const id = parseInt(targetUserId, 10);
    if (!Number.isFinite(id) || id <= 0) {
      throw new Error('Invalid target user');
    }
    return id;
  }
  return req.user.userId;
}

// ==========================================
// CHECK AVAILABILITY
// ==========================================
exports.checkAvailability = async (req, res) => {
  try {
    const { identifier, excludeUserId } = req.query;

    if (!identifier) {
      return errorResponse(res, 'Identifier is required', 400);
    }

    const excludeId =
      excludeUserId != null
        ? parseInt(excludeUserId, 10)
        : req.user?.userId || null;
    const { exists } = await authService.checkAvailability(identifier, excludeId || null);

    return successResponse(res, 'Availability check completed', { exists });
  } catch (error) {
    return serverError(res, error);
  }
};

// ==========================================
// REGISTER - Send OTP to new user
// ==========================================
// ==========================================
// REGISTER - Send OTP to new user
// ==========================================
exports.register = async (req, res) => {
  try {
    const {
      mobile,
      email,
      referralCode,
      utm_source,
      utm_medium,
      utm_campaign,
      utm_content,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      acquiredByAdminId,
      acquired_by_admin_id,
    } = req.body;
    // Pass object structure as expected by updated authService
    const result = await authService.register({
      mobile,
      email,
      referralCode,
      utm_source,
      utm_medium,
      utm_campaign,
      utm_content,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      acquiredByAdminId,
      acquired_by_admin_id,
      ipAddress: req.ip || req.socket?.remoteAddress,
    });

    return successResponse(res, 'OTP sent successfully', {
      identifier: mobile || email, // Return generic identifier
      expiresIn: result.expiresIn
    });
  } catch (error) {
    if (error.message.includes('already registered')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// VERIFY REGISTER OTP
// ==========================================
exports.verifyRegisterOTP = async (req, res) => {
  try {
    const { mobile, email, otp } = req.body;

    if (!mobile && !email) {
      return errorResponse(res, 'Mobile or Email is required', 400);
    }

    // Try verifying with whichever identifier has an OTP record
    // We try email first if it looks like they are verifying email, or mobile otherwise.
    let result;
    try {
      // Priority 1: If email is provided, try it
      if (email) {
        try {
          result = await authService.verifyRegisterOTP(email, otp);
        } catch (e) {
          // If it fails and we have mobile, we'll try mobile
          if (!mobile || (!e.message.includes('Invalid') && !e.message.includes('expired'))) throw e;
        }
      }

      // Priority 2: If no result yet and mobile is provided, try mobile
      if (!result && mobile) {
        result = await authService.verifyRegisterOTP(mobile, otp);
      }

      if (!result) {
        throw new Error('Invalid or expired OTP');
      }
    } catch (error) {
      if (error.message.includes('Invalid') || error.message.includes('Maximum')) {
        return errorResponse(res, error.message, 400);
      }
      throw error;
    }

    clearAdminAuthCookies(res);
    setAuthCookies(res, result.accessToken, result.refreshToken);

    // Log activity
    logUserActivity({
      userId: result.user.id,
      activityType: 'login',
      ipAddress: req.ip || req.socket?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    return createdResponse(res, 'Registration successful', {
      user: {
        ...result.user,
        mobile: result.user.mobile || null,
        email: result.user.email || null
      },
      profile: result.profile || null,
      expiresIn: result.expiresIn
    });
  } catch (error) {
    return serverError(res, error);
  }
};

// ==========================================
// LOGIN - Send OTP
// ==========================================
exports.login = async (req, res) => {
  try {
    const {
      mobile,
      email,
      referralCode,
      utm_source,
      utm_medium,
      utm_campaign,
      utm_content,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      acquiredByAdminId,
      acquired_by_admin_id,
    } = req.body;
    const identifier = mobile || email;

    if (!identifier) {
      return errorResponse(res, 'Mobile or Email is required', 400);
    }

    const ipAddress = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || 'unknown';
    const result = await authService.login(identifier, ipAddress, {
      referralCode,
      utm_source,
      utm_medium,
      utm_campaign,
      utm_content,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      acquiredByAdminId,
      acquired_by_admin_id,
    });

    return successResponse(res, 'OTP sent successfully', {
      identifier: identifier,
      twoFactorEnabled: result.twoFactorEnabled,
      expiresIn: result.expiresIn,
      channel: result.channel,
    });
  } catch (error) {
    const msg = error.message || '';
    if (isSmsUnavailableMessage(msg)) {
      return errorResponse(res, msg, 503, SMS_UNAVAILABLE_PAYLOAD);
    }
    if (
      msg.includes('not found') ||
      msg.includes('blocked') ||
      msg.includes('locked') ||
      msg.includes('Not Registered')
    ) {
      const status = msg.includes('blocked') ? 403 : msg.includes('locked') ? 423 : 404;
      return errorResponse(res, msg, status);
    }
    if (msg.includes('not verified')) {
      return errorResponse(res, msg, 401);
    }
    if (
      msg.includes('already linked') ||
      msg.includes('Valid email') ||
      msg.includes('Valid 10-digit') ||
      msg.includes('required') ||
      msg.includes('Too many')
    ) {
      return errorResponse(res, msg, 400);
    }
    if (
      msg.includes('Could not deliver') ||
      msg.includes('already being sent') ||
      msg.includes('Email service temporarily')
    ) {
      return errorResponse(res, msg, 503);
    }
    return serverError(res, error);
  }
};

// ==========================================
// VERIFY LOGIN OTP
// ==========================================
exports.verifyLoginOTP = async (req, res) => {
  try {
    const { mobile, email, otp, twoFactorToken } = req.body;
    const identifier = mobile || email;

    if (!identifier) {
      return errorResponse(res, 'Mobile or Email is required', 400);
    }

    const result = await authService.verifyLoginOTP(identifier, otp, twoFactorToken);

    clearAdminAuthCookies(res);
    setAuthCookies(res, result.accessToken, result.refreshToken);

    clearCache(result.user.id).catch((err) =>
      console.error('[Auth] Login cache clear failed:', err.message)
    );

    // Log activity
    logUserActivity({
      userId: result.user.id,
      activityType: 'login',
      ipAddress: req.ip || req.socket?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    return successResponse(res, 'Login successful', {
      user: {
        ...result.user,
        mobile: result.user.mobile || null,
        email: result.user.email || null
      },
      profile: result.profile || null,
      expiresIn: result.expiresIn
    });
  } catch (error) {
    if (error.message.includes('Invalid') || error.message.includes('locked') || error.message.includes('2FA')) {
      const status = error.message.includes('locked') ? 423 : error.message.includes('2FA') ? 400 : 400;
      return errorResponse(res, error.message, status,
        error.message.includes('2FA token required') ? { requires2FA: true } : null
      );
    }
    return serverError(res, error);
  }
};

// ==========================================
// RESEND OTP
// ==========================================
exports.resendOTP = async (req, res) => {
  try {
    const { mobile, email, otpType } = req.body;
    const identifier = mobile || email;

    const result = await authService.resendOTP(identifier, otpType);

    return successResponse(res, 'OTP resent successfully', {
      identifier: identifier,
      expiresIn: result.expiresIn,
      channel: result.channel,
    });
  } catch (error) {
    const msg = error.message || '';
    if (isSmsUnavailableMessage(msg)) {
      return errorResponse(res, msg, 503, SMS_UNAVAILABLE_PAYLOAD);
    }
    if (msg.includes('Invalid') || msg.includes('Too many') || msg.includes('not found')) {
      const status = msg.includes('Too many') ? 429 : 400;
      return errorResponse(res, msg, status);
    }
    if (
      msg.includes('Could not deliver') ||
      msg.includes('already being sent') ||
      msg.includes('Email service temporarily')
    ) {
      return errorResponse(res, msg, 503);
    }
    return serverError(res, error);
  }
};

// ==========================================
// REFRESH TOKEN
// ==========================================
exports.refreshToken = async (req, res) => {
  try {
    // Get refresh token from cookie instead of request body
    const refreshToken = resolveCustomerRefreshToken(req);

    if (!refreshToken) {
      return errorResponse(res, 'Session expired. Please log in again.', 401);
    }

    const result = await authService.refreshToken(refreshToken);

    clearAdminAuthCookies(res);
    setAuthCookies(res, result.accessToken, result.refreshToken);

    return successResponse(res, 'Token refreshed', {
      expiresIn: result.expiresIn
    });
  } catch (error) {
    const superseded = /elsewhere|compromised|expired/i.test(error.message || '');
    clearAuthCookies(res);
    if (superseded) {
      return errorResponse(res, error.message, 401, { code: 'SESSION_SUPERSEDED' });
    }
    if (error.message.includes('required') || error.message.includes('Invalid') || error.message.includes('not found')) {
      return errorResponse(res, error.message, 401);
    }
    return serverError(res, error);
  }
};

// ==========================================
// LOGOUT
// ==========================================
exports.logout = async (req, res) => {
  try {
    const sessionUserId = req.user?.userId || req.user?.id;

    // Get refresh token from cookie instead of request body
    const refreshToken = resolveCustomerRefreshToken(req);

    if (refreshToken) {
      await authService.logout(refreshToken);
    }

    if (sessionUserId) {
      await clearCache(sessionUserId);
    }

    clearAuthCookies(res);
    clearAdminAuthCookies(res);

    return successResponse(res, 'Logged out successfully');
  } catch (error) {
    // Clear cookies even if logout service fails
    clearAuthCookies(res);
    return serverError(res, error);
  }
};

// ==========================================
// SETUP 2FA
// ==========================================
exports.setup2FA = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await authService.setup2FA(userId);
    return successResponse(res, '2FA setup initiated', result);
  } catch (error) {
    if (error.message.includes('already enabled')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// VERIFY AND ENABLE 2FA
// ==========================================
exports.verify2FA = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { token } = req.body;
    await authService.verify2FA(userId, token);
    return successResponse(res, '2FA enabled successfully');
  } catch (error) {
    if (error.message.includes('Invalid') || error.message.includes('Please setup')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// DISABLE 2FA
// ==========================================
exports.disable2FA = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { token } = req.body;
    await authService.disable2FA(userId, token);
    return successResponse(res, '2FA disabled successfully');
  } catch (error) {
    if (error.message.includes('not enabled') || error.message.includes('Invalid')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// UPDATE PROFILE
// ==========================================
exports.updateProfile = async (req, res) => {
  try {
    const userId = req.user.userId;
    const profileData = req.body;

    // Convert camelCase to snake_case for DB
    const dbData = {};
    if (profileData.fullName) dbData.full_name = profileData.fullName;
    if (profileData.personalEmail) dbData.personal_email = profileData.personalEmail;
    if (profileData.companyName) dbData.company_name = profileData.companyName;
    if (profileData.companyType) dbData.company_type = profileData.companyType;
    if (profileData.currentJobJoiningDate) dbData.current_job_joining_date = profileData.currentJobJoiningDate;
    if (profileData.workExperienceStartDate) dbData.work_experience_start_date = profileData.workExperienceStartDate;
    if (profileData.employmentType) dbData.employment_type = profileData.employmentType;
    if (profileData.pancard) dbData.pancard = profileData.pancard;

    const result = await authService.updateProfile(userId, dbData);
    
    // Clear cache to ensure fresh data for /me
    await clearCache(userId);

    return successResponse(res, 'Profile updated successfully', {
      user: {
        ...result.user,
        mobile: result.user.mobile || null,
        email: result.user.email || null
      },
      profile: result.profile
    });
  } catch (error) {
    return serverError(res, error);
  }
};

// ==========================================
// SEND PERSONAL EMAIL VERIFICATION OTP
// ==========================================
exports.sendPersonalEmailVerificationOTP = async (req, res) => {
  try {
    const userId = resolvePersonalEmailUserId(req);
    const { email } = req.body;
    const result = await authService.sendPersonalEmailVerificationOTP(userId, email);
    if (result.alreadyVerified || result.autoVerified) {
      return successResponse(res, result.message || 'Personal email is already verified.', {
        alreadyVerified: true,
        autoVerified: Boolean(result.autoVerified),
      });
    }
    return successResponse(res, 'Verification OTP sent to your personal email', {
      expiresIn: result.expiresIn,
    });
  } catch (error) {
    if (error.message && (error.message.includes('not found') || error.message.includes('valid email'))) {
      return errorResponse(res, error.message, 400);
    }
    if (error.message.includes('already linked')) {
      return errorResponse(res, error.message, 409);
    }
    if (error.message.includes('Invalid target user')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// OFFICE EMAIL OTP (logged-in customer only)
// ==========================================
exports.sendOfficeEmailVerificationOTP = async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return errorResponse(res, 'Not authenticated', 401);
    const userService = require('../../admin/services/users/userService');
    const result = await userService.sendOfficeEmailOTP(userId, req.body?.email);
    return successResponse(res, result.message || 'OTP sent to office email', {
      officeEmail: result.officeEmail,
    });
  } catch (error) {
    if (error.message && /valid office email/i.test(error.message)) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.verifyOfficeEmailOTP = async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return errorResponse(res, 'Not authenticated', 401);
    const userService = require('../../admin/services/users/userService');
    const result = await userService.verifyOfficeEmailOTP(userId, req.body?.otp, req.body?.email);
    await clearCache(userId);
    const updated = await authService.getCurrentUser(userId);
    return successResponse(res, result.message || 'Office email verified successfully', {
      user: updated.user,
      profile: updated.profile,
    });
  } catch (error) {
    if (error.message && /valid office email|Invalid or expired|6-digit/i.test(error.message)) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.verifyOfficeEmailViaAPI = async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return errorResponse(res, 'Not authenticated', 401);
    const email = req.body?.email || req.body?.officeEmail;
    if (!email) return errorResponse(res, 'Official email is required', 400);

    const userService = require('../../admin/services/users/userService');
    const result = await userService.verifyOfficeEmailViaAPI(userId, email);
    await clearCache(userId);
    const updated = await authService.getCurrentUser(userId);
    return successResponse(res, result.message || 'Office email verified successfully', {
      user: updated.user,
      profile: updated.profile,
      verification: result.verification,
    });
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to verify office email', 400);
  }
};

// ==========================================
// VERIFY PERSONAL EMAIL OTP
// ==========================================
exports.verifyPersonalEmailOTP = async (req, res) => {
  try {
    const userId = resolvePersonalEmailUserId(req);
    const { otp } = req.body;

    if (!otp) {
      return errorResponse(res, 'OTP is required', 400);
    }

    const result = await authService.verifyPersonalEmailOTP(userId, otp);
    
    // Clear cache to ensure fresh data for /me
    await clearCache(userId);

    // Fetch updated user to return fresh state
    const updated = await authService.getCurrentUser(userId);

    return successResponse(res, result.message, {
      user: {
        ...updated.user,
        mobile: updated.user.mobile || null,
        email: updated.user.email || null
      },
      profile: updated.profile
    });
  } catch (error) {
    if (error.message.includes('Invalid') || error.message.includes('expired') || error.message.includes('not found')) {
      return errorResponse(res, error.message, 400);
    }
    if (error.message.includes('already linked')) {
      return errorResponse(res, error.message, 409);
    }
    if (error.message.includes('Invalid target user')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// SEND MOBILE VERIFICATION OTP
// ==========================================
exports.sendMobileVerificationOTP = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { mobile } = req.body;
    const result = await authService.sendMobileVerificationOTP(userId, mobile);
    return successResponse(res, 'Verification OTP sent to your mobile', {
      expiresIn: result.expiresIn
    });
  } catch (error) {
    if (error.message.includes('not found') || error.message.includes('already linked') || error.message.includes('already verified') || error.message.includes('Invalid')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// VERIFY MOBILE OTP
// ==========================================
exports.verifyMobileOTP = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { otp } = req.body;

    if (!otp) {
      return errorResponse(res, 'OTP is required', 400);
    }

    const result = await authService.verifyMobileOTP(userId, otp);
    
    // Clear cache to ensure fresh data for /me
    await clearCache(userId);

    // Fetch updated user to return fresh state
    const updated = await authService.getCurrentUser(userId);

    return successResponse(res, result.message, {
      user: {
        ...updated.user,
        mobile: updated.user.mobile || null,
        email: updated.user.email || null
      },
      profile: updated.profile
    });
  } catch (error) {
    if (error.message.includes('Invalid') || error.message.includes('expired') || error.message.includes('not found')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

// ==========================================
// GET CURRENT USER
// ==========================================
exports.getCurrentUser = async (req, res) => {
  try {
    // Check if it's an admin session (admin token has id, not userId)
    if (!req.user.userId && req.user.id && req.user.role === 'admin') {
      return successResponse(res, 'Admin session active', {
        user: {
          id: req.user.id,
          email: req.user.email,
          role: 'admin'
        },
        profile: null // Admins don't have user profiles
      });
    }

    const userId = req.user.userId;
    if (userId === null || userId === undefined) {
      return errorResponse(res, 'Invalid token payload', 401);
    }

    const result = await authService.getCurrentUser(userId);

    return successResponse(res, 'User fetched successfully', {
      user: {
        ...result.user,
        mobile: result.user.mobile || null,
        email: result.user.email || null
      },
      profile: result.profile
    });
  } catch (error) {
    if (error.message.includes('not found') || error.message.includes('Not Registered')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

// ==========================================
// GET REFERRAL STATS
// ==========================================
exports.getReferralStats = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await authService.getReferralStats(userId);
    return successResponse(res, 'Referral stats fetched successfully', result);
  } catch (error) {
    return serverError(res, error);
  }
};
