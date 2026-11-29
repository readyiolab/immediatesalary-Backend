const jwt = require('jsonwebtoken');
const db = require('../config/database');
const redis = require('../utils/infra/redis');
const { jwtSecret, jwtRefreshSecret } = require('../config/dotenvConfig');
const { resolveAdminAccessToken, resolveCustomerAccessToken } = require('../utils/auth/authCookieResolver');
const rateLimiterEngine = require('../utils/rate-limiter/RateLimiterEngine');

const isAdminApiRequest = (req) => {
  const url = req.originalUrl || req.url || '';
  if (!url.includes('/api/v1/admin') && !url.includes('/admin/')) {
    return false;
  }
  const publicAdminAuth = [
    '/admin/auth/login',
    '/admin/auth/register',
    '/admin/auth/token/refresh',
    '/admin/auth/2fa/enroll',
    '/admin/auth/2fa/confirm',
    '/admin/auth/2fa/verify',
    '/admin/auth/2fa/email-otp',
  ];
  return !publicAdminAuth.some((p) => url.includes(p));
};

/** Routes called from admin/DSA UI but mounted outside /admin (KYC, uploads, credit decision, underwriting, etc.) */
const isStaffSharedApiRequest = (req) => {
  const url = req.originalUrl || req.url || '';
  if (url.includes('/selfie/magic-')) return false;
  if (url.includes('/credit-decision/aa/webhook')) return false;
  return (
    url.includes('/api/v1/kyc/') ||
    url.includes('/kyc/') ||
    url.includes('/api/v1/upload/') ||
    url.includes('/upload/') ||
    url.includes('/api/v1/documents/') ||
    url.includes('/documents/') ||
    url.includes('/api/v1/credit-decision/') ||
    url.includes('/credit-decision/') ||
    url.includes('/api/v1/underwriting/') ||
    url.includes('/underwriting/') ||
    url.includes('/api/v1/cibil/') ||
    url.includes('/cibil/') ||
    url.includes('/api/v1/loan/products') ||
    url.includes('/loan/products') ||
    url.includes('/api/v1/loan/offers/') ||
    url.includes('/loan/offers/') ||
    url.includes('/api/v1/payment/') ||
    url.includes('/payment/') ||
    /\/bre\/application\/\d+\/evaluations/.test(url)
  );
};

/** DSA / telecaller assisted fill — admin acts on behalf of customer via targetUserId */
const isAdminAssistedCustomerRequest = (req) => {
  const targetUserId = req.query?.targetUserId || req.body?.targetUserId;
  if (!targetUserId) return false;
  const url = req.originalUrl || req.url || '';
  return (
    /\/loan\/applications\/\d+\/progress/.test(url) ||
    url.includes('/loan/step/complete') ||
    (url.includes('/loan/dashboard/status') && targetUserId) ||
    (url.includes('/loan/eligibility/check') && targetUserId) ||
    (url.includes('/auth/personal-email/verify/send') && targetUserId) ||
    (url.includes('/auth/personal-email/verify/confirm') && targetUserId) ||
    (url.includes('/documents/') && targetUserId) ||
    (url.includes('/kyc/') && targetUserId) ||
    (/\/loan\/applications\/\d+/.test(url) && targetUserId && req.method === 'GET')
  );
};
const { getClientIpAddress } = require('../utils/common/helpers');
const sessionService = require('../utils/auth/sessionService');

// ==========================================
// CONSTANTS
// ==========================================
const TABLES = require('../config/tables');
const { DISABLED_ROLE_CODES } = require('../utils/auth/staffSecurityPolicy');

/** In-process admin status — avoids Upstash round-trip on every admin GET (~200–400ms saved) */
const ADMIN_STATUS_L1 = new Map();
const ADMIN_STATUS_L1_TTL_MS = 300000;

/** Loan ownership — skip DB on repeated GETs for same app */
const LOAN_OWNERSHIP_L1 = new Map();
const LOAN_OWNERSHIP_L1_TTL_MS = 120000;

async function enforceSingleActiveSession(decoded, res) {
  const sessionId = decoded.sessionId;
  if (!sessionId) {
    return res.status(401).json({
      success: false,
      message: 'Session expired. Please log in again.',
      code: 'SESSION_SUPERSEDED',
    });
  }

  const isAdmin = !!decoded.isAdmin;
  const principalId = isAdmin ? decoded.id : decoded.userId || decoded.id;
  const active = await sessionService.isSessionActive(principalId, isAdmin, sessionId);

  if (!active) {
    return res.status(401).json({
      success: false,
      message: 'Session expired. Logged in elsewhere.',
      code: 'SESSION_SUPERSEDED',
    });
  }

  return null;
}

async function resolveActiveAdminRecord(adminId, selectFields = 'id, status, role') {
  const l1Key = String(adminId);
  const now = Date.now();
  const l1Hit = ADMIN_STATUS_L1.get(l1Key);
  if (l1Hit && now - l1Hit.ts < ADMIN_STATUS_L1_TTL_MS) {
    return l1Hit.data;
  }

  const cacheKey = `admin_status:${adminId}`;
  let admin = null;

  try {
    const cachedAdmin = await redis.get(cacheKey);
    if (cachedAdmin) {
      admin = typeof cachedAdmin === 'string' ? JSON.parse(cachedAdmin) : cachedAdmin;
    }
  } catch {
    // Redis optional
  }

  if (!admin) {
    admin = await db.select(TABLES.ADMINS, selectFields, 'id = ?', [adminId]);
    if (admin) {
      redis.set(cacheKey, admin, { ex: 300 }).catch(() => {});
    }
  }

  if (admin) {
    ADMIN_STATUS_L1.set(l1Key, { data: admin, ts: now });
  }
  return admin;
}

function invalidateAdminStatusCache(adminId) {
  if (!adminId) return;
  ADMIN_STATUS_L1.delete(String(adminId));
  redis.del(`admin_status:${adminId}`).catch(() => {});
}

const MAX_OTP_REQUESTS = 3;
const OTP_WINDOW_MINUTES = 15;

// ==========================================
// MIDDLEWARE FUNCTIONS
// ==========================================

/**
 * Verify JWT Token - Supports both Authorization header and HTTP-only cookies
 */
const authenticate = async (req, res, next) => {
  try {
    // Try to get token from Authorization header first
    const authHeader = req.headers.authorization;
    let token = null;

    const useAdminCookie = isAdminApiRequest(req) || isAdminAssistedCustomerRequest(req);

    if (useAdminCookie) {
      token = resolveAdminAccessToken(req);
    } else if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else if (isStaffSharedApiRequest(req)) {
      // Admin UI calls /kyc/* and /upload/* — prefer admin cookie if both exist
      token = resolveAdminAccessToken(req) || resolveCustomerAccessToken(req);
    } else {
      token = resolveCustomerAccessToken(req);
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Access token required',
      });
    }

    try {
      const decoded = jwt.verify(token, jwtSecret);

      if (decoded.purpose === 'staff_2fa_enroll' || decoded.purpose === 'staff_2fa_login') {
        return res.status(401).json({
          success: false,
          message: 'Finish sign-in verification before using the admin portal.',
          code: 'CHALLENGE_TOKEN',
        });
      }

      if (useAdminCookie && !decoded.isAdmin) {
        return res.status(403).json({
          success: false,
          message: 'Admin access required',
        });
      }

      const roleCodes = [decoded.role_code, decoded.role]
        .map((role) => String(role || '').trim().toLowerCase().replace(/\s+/g, '_'));
      if (decoded.isAdmin && roleCodes.some((role) => DISABLED_ROLE_CODES.has(role))) {
        return res.status(403).json({
          success: false,
          message: 'This role has been retired',
        });
      }

      const sessionBlock = await enforceSingleActiveSession(decoded, res);
      if (sessionBlock) return sessionBlock;

      req.user = decoded;

      // [ASSISTED MODE SUPPORT] — HIGH-02 fix: role-gated + audit logged
      if (decoded.isAdmin) {
        req.admin = {
          id: decoded.id,
          role: decoded.role,
          email: decoded.email
        };

        const targetUserId = req.body.targetUserId || req.query.targetUserId;
        if (targetUserId) {
          // Telecaller assisted fill (customer APIs). Upload routes also need
          // targetUserId so staff can put files in the customer S3 folder.
          const url = req.originalUrl || req.url || '';
          const isUploadRequest = url.includes('/upload/');
          const assistedRoles = ['super_admin', 'org_admin', 'admin', 'telecaller'];
          // Step 4 selfie + document uploads: all loan-ops roles (aligned with face match)
          const uploadStaffRoles = [
            'super_admin',
            'org_admin',
            'admin',
            'credit_manager',
            'underwriter',
            'operations',
            'operations_manager',
            'telecaller',
            'approver',
          ];
          const allowedRoles = isUploadRequest ? uploadStaffRoles : assistedRoles;
          const role = String(decoded.role_code || decoded.role || '')
            .trim()
            .toLowerCase()
            .replace(/\s+/g, '_');
          if (!allowedRoles.includes(role)) {
            return res.status(403).json({
              success: false,
              message: 'Your role does not permit assisted mode'
            });
          }
          const parsedTarget = parseInt(targetUserId, 10);
          if (!Number.isFinite(parsedTarget) || parsedTarget <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid target user ID' });
          }
          // Upload-to-customer-folder is normal staff behavior; do not log as ASSISTED_MODE (looks like a security incident).
          if (isUploadRequest) {
            console.log(
              `[STAFF_UPLOAD] Admin ${decoded.id} (${decoded.role}) → customer ${parsedTarget} ${req.method} ${req.originalUrl}`
            );
          } else {
            console.warn(
              `[ASSISTED_MODE] Admin ${decoded.id} (${decoded.role}) acting as User ${parsedTarget} on ${req.method} ${req.originalUrl}`
            );
          }
          // Overwrite userId with the target customer ID
          req.user.userId = parsedTarget;
          req.user._isAssistedMode = true;
          req.user._originalAdminId = decoded.id;
        }
      }

      next();
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return res.status(401).json({
          success: false,
          message: 'Token expired',
          code: 'TOKEN_EXPIRED'
        });
      }
      return res.status(401).json({
        success: false,
        message: 'Invalid token'
      });
    }
  } catch (error) {
    console.error('Auth middleware error:', error);
    return res.status(500).json({
      success: false,
      message: 'Authentication error'
    });
  }
};

/**
 * Verify Admin Token
 */
const verifyAdminToken = async (req, res, next) => {
  try {
    // Try to get token from Authorization header first
    const authHeader = req.headers.authorization;
    let token = null;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else {
      token = resolveAdminAccessToken(req);
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Access token required'
      });
    }

    try {
      const decoded = jwt.verify(token, jwtSecret);

      // Check if it's an admin token
      if (!decoded.isAdmin) {
        return res.status(403).json({
          success: false,
          message: 'Admin access required'
        });
      }

      const sessionBlock = await enforceSingleActiveSession(decoded, res);
      if (sessionBlock) return sessionBlock;

      const admin = await resolveActiveAdminRecord(decoded.id, 'id, role, status');

      if (!admin) {
        return res.status(401).json({
          success: false,
          message: 'Admin not found'
        });
      }

      if (admin.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'Admin account is not active'
        });
      }

      req.admin = {
        id: admin.id,
        role: admin.role,
        email: decoded.email
      };

      next();
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return res.status(401).json({
          success: false,
          message: 'Token expired',
          code: 'TOKEN_EXPIRED'
        });
      }
      return res.status(401).json({
        success: false,
        message: 'Invalid token'
      });
    }
  } catch (error) {
    console.error('Admin auth middleware error:', error);
    return res.status(500).json({
      success: false,
      message: 'Authentication error'
    });
  }
};

/**
 * Verify Super Admin Token
 */
const verifySuperAdminToken = async (req, res, next) => {
  try {
    // First verify admin token
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        message: 'Access token required'
      });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, jwtSecret);

    if (!decoded.isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Admin access required'
      });
    }

    const admin = await db.select(TABLES.ADMINS, 'id, role, status', 'id = ?', [decoded.id]);

    if (!admin || admin.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Admin account not found or inactive'
      });
    }

    // Check for super_admin role
    if (admin.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Super admin access required'
      });
    }

    req.admin = {
      id: admin.id,
      role: admin.role,
      email: decoded.email
    };

    next();
  } catch (error) {
    console.error('Super admin auth error:', error);
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired token'
    });
  }
};

/**
 * OTP Rate Limiter - FIXED: Only query by mobile (no email column in tbl_otps)
 */
const otpRateLimiter = async (req, res, next) => {
  try {
    const { mobile, email } = req.body;
    const identifier = mobile || email;
    const ip = getClientIpAddress(req);

    if (!identifier) {
      return res.status(400).json({
        success: false,
        message: 'Mobile number or Email is required'
      });
    }

    // ✅ SECURITY: Atomic Sliding Window Rate Limiting (Eliminates TOCTOU Race Condition)
    // Combines IP + Fingerprint composite key, preventing IP rotation abuse and NAT collisions.
    const compositeKey = rateLimiterEngine.generateKey(req, 'rl:sw:otp:client');
    const otpWindowSeconds = OTP_WINDOW_MINUTES * 60;
    const clientLimitRes = await rateLimiterEngine.consumeSlidingWindow(compositeKey, 10, otpWindowSeconds, 1);

    if (!clientLimitRes.allowed) {
      const retryAfter = clientLimitRes.retryAfter || 60;
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        success: false,
        message: 'Too many OTP requests from this device/IP. Please try again later.',
        retryAfter: `${retryAfter}s`
      });
    }

    // Determine query condition based on identifier type
    let query, params;
    if (mobile) {
      query = `SELECT COUNT(*) as count FROM ${TABLES.OTPS} 
                 WHERE mobile = ? 
                 AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)`;
      params = [mobile, OTP_WINDOW_MINUTES];
    } else {
      query = `SELECT COUNT(*) as count FROM ${TABLES.OTPS} 
                 WHERE email = ? 
                 AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)`;
      params = [email, OTP_WINDOW_MINUTES];
    }

    const result = await db.queryAll(query, params);
    const count = result[0]?.count || 0;

    if (count >= MAX_OTP_REQUESTS) {
      const retryAfter = OTP_WINDOW_MINUTES * 60;
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        success: false,
        message: `Too many OTP requests. Please try again after ${OTP_WINDOW_MINUTES} minutes.`,
        retryAfter: `${retryAfter}s`
      });
    }

    next();
  } catch (error) {
    console.error('OTP Rate Limiter Error:', error);
    // HIGH-06 fix: FAIL CLOSED — if we can't verify rate limits, deny the request
    return res.status(503).json({
      success: false,
      message: 'Service temporarily unavailable. Please try again in a moment.'
    });
  }
};

/**
 * Check if user is active
 */
const checkUserActive = async (req, res, next) => {
  try {
    const userId = req.user?.userId;

    if (userId === null || userId === undefined) {
      return res.status(401).json({
        success: false,
        message: 'User not authenticated'
      });
    }

    const user = await db.select(TABLES.USERS, 'status', 'id = ?', [userId]);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    if (user.status === 'blocked') {
      return res.status(403).json({
        success: false,
        message: 'Your account has been blocked. Please contact support.'
      });
    }

    if (user.status === 'suspended') {
      return res.status(403).json({
        success: false,
        message: 'Your account has been suspended. Please contact support.'
      });
    }

    if (user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Account not active'
      });
    }

    next();
  } catch (error) {
    console.error('Check user active error:', error);
    return res.status(500).json({
      success: false,
      message: 'Error checking user status'
    });
  }
};

/**
 * Optional auth - doesn't fail if no token
 */
const optionalAuth = async (req, res, next) => {
  try {
    // Try to get token from: Authorization header → cookie
    const authHeader = req.headers.authorization;
    let token = null;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else {
      token = resolveAdminAccessToken(req) || resolveCustomerAccessToken(req);
    }

    if (!token) {
      req.user = null;
      req.admin = null;
      return next();
    }

    try {
      const decoded = jwt.verify(token, jwtSecret);

      if (decoded.isAdmin) {
        // Admin token — set req.admin so download handler recognises admin access
        req.admin = { id: decoded.id, role: decoded.role, email: decoded.email };
        req.user = decoded; // also set user for backward compat
      } else {
        req.user = decoded;
      }
    } catch (err) {
      req.user = null;
      req.admin = null;
    }

    next();
  } catch (error) {
    req.user = null;
    req.admin = null;
    next();
  }
};

/**
 * Validate mobile number format
 */
const validateMobile = (req, res, next) => {
  const { mobile } = req.body;

  if (!mobile) {
    return res.status(400).json({
      success: false,
      message: 'Mobile number is required'
    });
  }

  // Remove any spaces or dashes
  const cleanMobile = mobile.replace(/[\s-]/g, '');

  // Check if it's a valid 10-digit Indian mobile number
  const mobileRegex = /^[6-9]\d{9}$/;

  if (!mobileRegex.test(cleanMobile)) {
    return res.status(400).json({
      success: false,
      message: 'Please enter a valid 10-digit mobile number'
    });
  }

  // Store cleaned mobile in request
  req.body.mobile = cleanMobile;
  next();
};

/**
 * Validate OTP format
 */
const validateOTP = (req, res, next) => {
  const { otp } = req.body;

  if (!otp) {
    return res.status(400).json({
      success: false,
      message: 'OTP is required'
    });
  }

  // Check if OTP is 6 digits
  const otpRegex = /^\d{6}$/;

  if (!otpRegex.test(otp)) {
    return res.status(400).json({
      success: false,
      message: 'Please enter a valid 6-digit OTP'
    });
  }

  next();
};

/**
 * Verify that the user owns the loan application
 */
const verifyLoanOwnership = async (req, res, next) => {
  try {
    const { applicationId } = req.params;
    const userId = req.user?.userId;

    if (!applicationId) {
      return res.status(400).json({
        success: false,
        message: 'Application ID is required'
      });
    }

    // [ASSISTED MODE SUPPORT]
    // If requester is an admin, bypass ownership check
    if (req.user?.isAdmin) {
      if (!userId) {
        const ownKey = `admin:${applicationId}`;
        const now = Date.now();
        const l1 = LOAN_OWNERSHIP_L1.get(ownKey);
        if (l1 && now - l1.ts < LOAN_OWNERSHIP_L1_TTL_MS) {
          req.user.userId = l1.userId;
          return next();
        }
        const app = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [applicationId]);
        if (app) {
          req.user.userId = app.user_id;
          LOAN_OWNERSHIP_L1.set(ownKey, { userId: app.user_id, ts: now });
        }
      }
      return next();
    }

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'User not authenticated'
      });
    }

    const ownKey = `${userId}:${applicationId}`;
    const now = Date.now();
    const l1Hit = LOAN_OWNERSHIP_L1.get(ownKey);
    if (l1Hit && now - l1Hit.ts < LOAN_OWNERSHIP_L1_TTL_MS) {
      req.loanApplication = l1Hit.application;
      return next();
    }

    // Check if the loan application belongs to the user
    // Select repayment-needed columns once so getRepaymentDetails can skip a second loan SELECT
    const application = await db.select(
      'tbl_loan_applications',
      'id, user_id, lead_id, loan_account_number, application_status, principal_amount, approved_amount, tenure_days, applied_interest_rate_daily, total_repayment_amount, total_payable, disbursed_at, due_date',
      'id = ?',
      [applicationId]
    );

    if (!application) {
      return res.status(404).json({
        success: false,
        message: 'Loan application not found'
      });
    }

    if (application.user_id !== userId) {
      return res.status(403).json({
        success: false,
        message: 'You do not have access to this loan application'
      });
    }

    LOAN_OWNERSHIP_L1.set(ownKey, { application, ts: now });
    req.loanApplication = application;
    next();
  } catch (error) {
    console.error('Verify Loan Ownership Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to verify loan ownership'
    });
  }
};

/**
 * Admin only middleware - requires user to be an admin
 */
const adminOnly = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    if (!req.user.isAdmin) {
      console.warn(`[adminOnly] Rejecting non-admin access attempt: UserID: ${req.user.id}, Role: ${req.user.role}`);
      return res.status(403).json({
        success: false,
        message: 'Admin access required'
      });
    }

    // Fast path: active admin encoded in JWT (avoids Redis/DB on every admin GET)
    if (req.user.adminStatus === 'active') {
      return next();
    }

    let admin;
    try {
      admin = await resolveActiveAdminRecord(req.user.id, 'id, status, role');
    } catch (cacheError) {
      console.error(`[adminOnly] Cache/DB Error: ${cacheError.message}`);
      admin = await db.select(TABLES.ADMINS, 'id, status, role', 'id = ?', [req.user.id]);
    }

    if (!admin) {
      console.error(`[adminOnly] Admin account not found for ID: ${req.user.id}`);
      return res.status(401).json({
        success: false,
        message: 'Admin account not found. Please log in again.'
      });
    }

    if (admin.status !== 'active') {
      console.warn(`[adminOnly] Rejecting inactive admin: ID: ${req.user.id}, Status: ${admin.status}`);
      return res.status(403).json({
        success: false,
        message: 'Admin account is not active.'
      });
    }

    next();
  } catch (error) {
    console.error('Admin Only Middleware Exception:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error during authorization',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * Super Admin only middleware - requires user to be a super admin
 * HIGH-04 fix: Verify current role from database, not stale JWT claim
 */
const { canReadStaffDirectory } = require('../utils/staffDirectoryAccess');

async function loadActiveAdminRole(req) {
  if (!req.user) {
    return { error: { status: 401, message: 'Authentication required' } };
  }
  if (!req.user.isAdmin) {
    return { error: { status: 403, message: 'Admin access required' } };
  }
  let admin;
  try {
    admin = await resolveActiveAdminRecord(req.user.id, 'id, role, status');
  } catch (cacheError) {
    admin = await db.select(TABLES.ADMINS, 'id, role, status', 'id = ?', [req.user.id]);
  }
  if (!admin || admin.status !== 'active') {
    return { error: { status: 403, message: 'Admin account not found or inactive' } };
  }
  return { admin };
}

const staffDirectoryRead = async (req, res, next) => {
  try {
    const { admin, error } = await loadActiveAdminRole(req);
    if (error) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    if (!canReadStaffDirectory(admin.role)) {
      return res.status(403).json({
        success: false,
        message: 'You can only view this page as Admin or Super Admin',
      });
    }
    next();
  } catch (error) {
    console.error('Staff directory read middleware:', error);
    return res.status(500).json({ success: false, message: 'Internal server error during authorization' });
  }
};

const superAdminOnly = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    if (!req.user.isAdmin) {
      console.warn(`[superAdminOnly] Rejecting non-admin access attempt: UserID: ${req.user.id}, Role: ${req.user.role}`);
      return res.status(403).json({
        success: false,
        message: 'Super admin access required'
      });
    }

    // Always verify current role from DB (not JWT claim which could be stale)
    let admin;
    try {
      admin = await resolveActiveAdminRecord(req.user.id, 'id, role, status');
    } catch (cacheError) {
      admin = await db.select(TABLES.ADMINS, 'id, role, status', 'id = ?', [req.user.id]);
    }

    if (!admin || admin.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Admin account not found or inactive'
      });
    }

    if (admin.role !== 'super_admin') {
      console.warn(`[superAdminOnly] Rejecting role ${admin.role} for admin ${req.user.id}`);
      return res.status(403).json({
        success: false,
        message: 'Super admin access required'
      });
    }

    next();
  } catch (error) {
    console.error('Super Admin Only Middleware Exception:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error during authorization',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/** Super Admin or Org Admin (Admin). Role CRUD uses this; Super Admin role stays locked for org_admin in routes. */
const operatorAdminOnly = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    if (!req.user.isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Admin access required'
      });
    }

    let admin;
    try {
      admin = await resolveActiveAdminRecord(req.user.id, 'id, role, status');
    } catch (cacheError) {
      admin = await db.select(TABLES.ADMINS, 'id, role, status', 'id = ?', [req.user.id]);
    }

    if (!admin || admin.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Admin account not found or inactive'
      });
    }

    if (admin.role !== 'super_admin' && admin.role !== 'org_admin') {
      return res.status(403).json({
        success: false,
        message: 'Admin access required'
      });
    }

    next();
  } catch (error) {
    console.error('Operator admin middleware exception:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error during authorization',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * Log admin activity
 */
const logAdminActivity = async (req, res, next) => {
  try {
    // Skip read-only GET traffic — avoids a DB write on every cached application view
    if (req.method === 'GET') {
      return next();
    }

    if (req.user && req.user.isAdmin) {
      const originalSend = res.send;

      res.send = function (body) {
        // Log after response
        db.insert('tbl_admin_activity_logs', {
          admin_id: req.user.id,
          action_type: `${req.method} ${req.originalUrl}`,
          target_table: req.params.table || null,
          target_id: req.params.id || req.params.applicationId || req.params.userId || null,
          target_user_id: req.params.userId || req.body?.userId || null,
          ip_address: req.ip || req.connection?.remoteAddress,
          user_agent: req.headers['user-agent']
        }).catch(err => console.error('Admin log error:', err));

        return originalSend.call(this, body);
      };
    }
    next();
  } catch (error) {
    console.error('Log Admin Activity Error:', error);
    next();
  }
};

module.exports = {
  authenticate,
  verifyAdminToken,
  verifySuperAdminToken,
  otpRateLimiter,
  checkUserActive,
  optionalAuth,
  validateMobile,
  validateOTP,
  verifyLoanOwnership,
  adminOnly,
  superAdminOnly,
  operatorAdminOnly,
  staffDirectoryRead,
  logAdminActivity,
  invalidateAdminStatusCache
};