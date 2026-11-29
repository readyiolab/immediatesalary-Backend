const bcrypt = require('bcryptjs');
const db = require('../../../config/database');
const { generateUUID, generateOTP, safeJsonParse, isValidEmail } = require('../../../utils/common/helpers');
const {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  generate2FASecret,
  generate2FAQRCode,
  verify2FAToken,
  verifyTotpDetailed
} = require('../../../utils/auth/jwtHelper');
const { sealIfPlain } = require('../../../utils/auth/totpCrypto');
const { sendSMSOTP, sendEmailOTP, sendWhatsAppOTP } = require('../../../services/notification/notificationService');
const riskService = require('../../../services/audit/riskService');
const {
  otpExpiryMinutes,
  emailOtpExpiryMinutes,
  jwtExpiresIn,
  authSmsOtpEnabled,
  vextroWhatsAppEnabled,
} = require('../../../config/dotenvConfig');

const SMS_OTP_UNAVAILABLE =
  'Mobile verification is temporarily unavailable. Please login or register with email.';

function assertAuthSmsOtpAllowed(type) {
  if (type === 'mobile' && !authSmsOtpEnabled && !vextroWhatsAppEnabled) {
    throw new Error(SMS_OTP_UNAVAILABLE);
  }
}
const moment = require('moment');
const bloomFilter = require('../../../utils/identity/bloomFilterAdvanced');
const redis = require('../../../utils/infra/redis');
const sessionService = require('../../../utils/auth/sessionService');
const {
  normalizeEmail,
  assertPersonalEmailAvailableForUser,
  assertEmailAvailable,
  assertMobileAvailable,
  findEmailOwner,
  isEmailRegisteredForOtherUser,
  isMobileRegisteredForOtherUser,
} = require('../../../utils/identity/emailOwnership');
const { ensureCustomerCode } = require('../../../utils/identity/customerIdentity');

// ==========================================
// CONSTANTS
// ==========================================
const TABLES = require('../../../config/tables');

const OTP_TYPES = {
  REGISTER: 'register',
  LOGIN: 'login',
  FORGOT_PASSWORD: 'forgot_password',
  VERIFY_PERSONAL_EMAIL: 'verify_personal_email',
  VERIFY_OFFICE_EMAIL: 'verify_office_email',
  VERIFY_MOBILE: 'verify_mobile',
  CRIF_CONSENT: 'crif_consent',
};

const USER_STATUS = {
  PENDING: 'pending',
  ACTIVE: 'active',
  BLOCKED: 'blocked'
};

const MAX_OTP_ATTEMPTS = 3;
const MAX_LOGIN_ATTEMPTS = 5;
const LOCK_DURATION_MINUTES = 30;
const TOKEN_EXPIRY_DAYS = 30;

// ==========================================
// HELPER FUNCTIONS
// ==========================================

/**
 * Check if user account is locked
 */
function isAccountLocked(user) {
  return user.locked_until && moment(user.locked_until).isAfter(moment());
}

/**
 * Get remaining lock time in minutes
 */
function getRemainingLockTime(user) {
  return moment(user.locked_until).diff(moment(), 'minutes');
}

/**
 * Generate unique referral code
 */
function generateReferralCode(length = 8) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Avoid confusing O,0,1,I
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

/**
 * Format user response object
 */
function formatUserResponse(user) {
  return {
    id: user.id,
    uuid: user.uuid,
    mobile: user.mobile,
    email: user.email,
    role: user.role,
    twoFactorEnabled: user.two_factor_enabled === 1,
    status: user.status,
    lastLogin: user.last_login,
    isMobileVerified: user.is_mobile_verified === 1,
    isEmailVerified: user.is_email_verified === 1
  };
}

/**
 * Generate and store OTP
 * Supports both Mobile and Email.
 * - Reuses a recent unused OTP (avoids double-click invalidating a late email)
 * - Awaits delivery with retries so we don't claim "sent" when SMTP failed
 */
async function generateAndStoreOTP(userId, identifier, type, otpType, options = {}) {
  const lockKey = `otp:send:${otpType}:${type}:${String(identifier).toLowerCase()}`;
  const identifierColumn = type === 'mobile' ? 'mobile' : 'email';
  // Email via Hostinger SMTP is often delayed by Gmail; keep codes usable longer than SMS.
  const expiryMinutes =
    options.expiryMinutes ??
    (type === 'email'
      ? (emailOtpExpiryMinutes || 10)
      : (otpExpiryMinutes || 2));
  const reuseWindowSeconds = type === 'email' ? 180 : 90;

  const findRecentOtp = () =>
    db.query(
      `SELECT id, otp, expires_at, created_at
       FROM ${TABLES.OTPS}
       WHERE otp_type = ?
         AND ${identifierColumn} = ?
         AND is_used = 0
         AND expires_at > UTC_TIMESTAMP()
         AND created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${reuseWindowSeconds} SECOND)
       ORDER BY id DESC
       LIMIT 1`,
      [otpType, identifier]
    );

  let lockHeld = false;
  try {
    const acquired = await redis.set(lockKey, '1', { ex: 15, nx: true });
    lockHeld = acquired === 'OK' || acquired === true;
  } catch (_) {
    lockHeld = true; // proceed without redis coordination
  }

  // Another request is sending — wait for its OTP, then resend the same code
  if (!lockHeld) {
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const peerOtp = await findRecentOtp();
      if (peerOtp?.otp) {
        try {
          if (type === 'mobile') await sendSMSOTP(identifier, peerOtp.otp);
          else await sendEmailOTP(identifier, peerOtp.otp);
        } catch (deliveryErr) {
          console.error(`[OTP-DELIVERY] Peer-resend failed for ${identifier}:`, deliveryErr.message);
          // Peer already stored OTP — still success for user; they can Resend
        }
        const expiresInSec = Math.max(
          30,
          moment.utc(peerOtp.expires_at).diff(moment.utc(), 'seconds') || expiryMinutes * 60
        );
        return { otp: peerOtp.otp, expiresIn: expiresInSec, reused: true };
      }
      try {
        const acquired = await redis.set(lockKey, '1', { ex: 15, nx: true });
        if (acquired === 'OK' || acquired === true) {
          lockHeld = true;
          break;
        }
      } catch (_) {
        lockHeld = true;
        break;
      }
    }
    if (!lockHeld) {
      throw new Error('OTP is already being sent. Please wait a few seconds and check your inbox.');
    }
  }

  try {
    const recentOtp = await findRecentOtp();
    let otp;
    let expiresAt;

    if (recentOtp?.otp) {
      otp = recentOtp.otp;
      expiresAt = recentOtp.expires_at;
      console.log(`[OTP] Reusing recent ${otpType} OTP for ${identifier} (id=${recentOtp.id})`);
    } else {
      otp = generateOTP(6);
      expiresAt = moment().utc().add(expiryMinutes, 'minutes').format('YYYY-MM-DD HH:mm:ss');

      let deleteWhere = 'otp_type = ?';
      let deleteParams = [otpType];
      if (type === 'mobile') {
        deleteWhere += ' AND mobile = ?';
        deleteParams.push(identifier);
      } else {
        deleteWhere += ' AND email = ?';
        deleteParams.push(identifier);
      }
      await db.delete(TABLES.OTPS, deleteWhere, deleteParams);

      const insertData = {
        user_id: userId,
        otp,
        otp_type: otpType,
        expires_at: expiresAt
      };
      if (type === 'mobile') insertData.mobile = identifier;
      else insertData.email = identifier;

      await db.insert(TABLES.OTPS, insertData);
    }

    let deliveryChannel = type === 'email' ? 'email' : 'sms';
    try {
      if (type === 'mobile') {
        const delivery = await sendSMSOTP(identifier, otp);
        const raw = String(delivery?.channel || '').toLowerCase();
        if (raw === 'whatsapp') deliveryChannel = 'whatsapp';
        else if (raw === 'smsgw' || raw === 'sms' || raw === '2factor') deliveryChannel = 'sms';
        else deliveryChannel = 'sms';
      } else {
        await sendEmailOTP(identifier, otp);
      }
    } catch (deliveryErr) {
      console.error(`[OTP-DELIVERY] Failed ${type} OTP to ${identifier}:`, deliveryErr.message);
      throw new Error(
        type === 'email'
          ? 'Could not deliver OTP email right now. Please tap Resend in a few seconds.'
          : SMS_OTP_UNAVAILABLE
      );
    }

    const expiresInSec = Math.max(
      30,
      moment.utc(expiresAt).diff(moment.utc(), 'seconds') || expiryMinutes * 60
    );

    return { otp, expiresIn: expiresInSec, channel: deliveryChannel, reused: !!recentOtp?.otp };
  } finally {
    try {
      await redis.del(lockKey);
    } catch (_) {
      /* ignore */
    }
  }
}

/**
 * Verify OTP and return record if valid
 */
async function verifyOTP(identifier, otp, type, otpType) {
  const identifierColumn = type === 'mobile' ? 'mobile' : 'email';
  const otpRecord = await db.query(`
    SELECT id, user_id, otp, attempts
    FROM ${TABLES.OTPS}
    WHERE otp_type = ?
      AND is_used = 0
      AND expires_at > UTC_TIMESTAMP()
      AND ${identifierColumn} = ?
    ORDER BY id DESC
    LIMIT 1
  `, [otpType, identifier]);

  if (!otpRecord) {
    return null;
  }

  if (otpRecord.attempts >= MAX_OTP_ATTEMPTS) {
    throw new Error('Maximum OTP attempts exceeded. Please request a new OTP.');
  }

  if (otpRecord.otp !== otp) {
    await db.update(TABLES.OTPS, { attempts: otpRecord.attempts + 1 }, 'id = ?', [otpRecord.id]);
    return null;
  }

  return otpRecord;
}

function mobileVariantsOf(mobile10) {
  return [mobile10, `+91${mobile10}`, `91${mobile10}`, `+91 ${mobile10}`];
}

async function assertNoVerifiedMobileOwner(userId, mobile10) {
  const owner = await db.query(
    `SELECT id FROM ${TABLES.USERS}
     WHERE mobile IN (?, ?, ?, ?) AND id != ? AND is_mobile_verified = 1
     LIMIT 1`,
    [...mobileVariantsOf(mobile10), userId]
  );
  if (owner?.id) {
    throw new Error('This mobile number is already linked with another account.');
  }
}

/**
 * Drop unverified copies of this mobile from other accounts once the caller proved ownership via OTP.
 */
async function releaseStaleMobileClaims(userId, mobile10) {
  const variants = mobileVariantsOf(mobile10);
  await Promise.all([
    db.queryAll(
      `UPDATE ${TABLES.USER_PROFILES} SET mobile = NULL WHERE mobile IN (?, ?, ?, ?) AND user_id != ?`,
      [...variants, userId]
    ),
    db.queryAll(
      `UPDATE ${TABLES.USERS} SET mobile = NULL
       WHERE mobile IN (?, ?, ?, ?) AND id != ? AND is_mobile_verified = 0`,
      [...variants, userId]
    ),
  ]);
}

/**
 * If mobile OTP send fails right after creating a brand-new pending user, remove the
 * mobile claim (or the empty shell) so email login can use the same number later.
 */
async function cleanupFailedMobilePendingUser(userId) {
  const user = await db.select(
    TABLES.USERS,
    'id, mobile, email, is_mobile_verified, is_email_verified, status',
    'id = ?',
    [userId]
  );
  if (!user) return;
  if (Number(user.is_mobile_verified) === 1) return;
  if (Number(user.is_email_verified) === 1) return;
  if (user.email) return;

  const app = await db.query(
    `SELECT id FROM ${TABLES.LOAN_APPLICATIONS} WHERE user_id = ? LIMIT 1`,
    [userId]
  );
  const profile = await db.select(TABLES.USER_PROFILES, 'id', 'user_id = ?', [userId]);

  if (app?.id || profile?.id) {
    await db.update(TABLES.USERS, { mobile: null }, 'id = ? AND is_mobile_verified = 0', [userId]);
    if (profile?.id) {
      await db.update(TABLES.USER_PROFILES, { mobile: null }, 'user_id = ?', [userId]);
    }
    console.warn(`[AUTH] Cleared mobile on pending user ${userId} after OTP delivery failure`);
    return;
  }

  await db.delete(TABLES.USERS, 'id = ? AND is_mobile_verified = 0 AND (email IS NULL OR email = "")', [userId]);
  console.warn(`[AUTH] Deleted empty pending user ${userId} after OTP delivery failure`);
}

/**
 * Generate and store tokens (single active session per user/admin).
 */
async function generateTokens(user, isAdmin = false, options = {}) {
  const { rotate = false, existingSessionId = null } = options;
  const userId = user.id;

  let sessionId = existingSessionId;

  if (!rotate) {
    await sessionService.revokeAllSessionsForPrincipal(userId, isAdmin);
    sessionId = sessionService.generateSessionId();
  } else {
    if (!sessionId) {
      throw new Error('Session expired. Please log in again.');
    }
    const active = await sessionService.getActiveSession(userId, isAdmin);
    if (active && active.sessionId !== sessionId) {
      throw new Error('Session expired. Logged in elsewhere.');
    }
    if (active?.refreshToken) {
      await sessionService.revokeRefreshTokenOnly(userId, isAdmin, active.refreshToken);
    }
  }

  const accessToken = generateAccessToken({
    id: user.id,
    userId: user.id,
    uuid: user.uuid,
    role: isAdmin ? (user.role_code || user.role) : user.role,
    role_code: isAdmin ? (user.role_code || user.role) : undefined,
    roleId: isAdmin ? user.role_id : undefined,
    isAdmin: !!isAdmin,
    adminStatus: isAdmin ? (user.status || 'active') : undefined,
    sessionId,
  });

  const refreshToken = generateRefreshToken({
    userId: user.id,
    uuid: user.uuid,
    isAdmin: !!isAdmin,
    sessionId,
  });

  const sessionKey = `auth:session:${refreshToken}`;
  const sessionData = {
    userId: user.id,
    uuid: user.uuid,
    isAdmin: !!isAdmin,
    role: isAdmin ? user.role_code || user.role : user.role,
    sessionId,
    createdAt: Date.now(),
  };

  try {
    await redis.set(sessionKey, JSON.stringify(sessionData), { ex: TOKEN_EXPIRY_DAYS * 24 * 60 * 60 });
  } catch (err) {
    console.warn('[AuthService] Redis session set fallback:', err.message);
  }
  await sessionService.setActiveSession(userId, isAdmin, sessionId, refreshToken);

  const idColumn = isAdmin ? 'admin_id' : 'user_id';
  await db.insert(TABLES.REFRESH_TOKENS, {
    [idColumn]: user.id,
    token: refreshToken,
    expires_at: moment().utc().add(TOKEN_EXPIRY_DAYS, 'days').format('YYYY-MM-DD HH:mm:ss'),
  });

  return { accessToken, refreshToken };
}

// ==========================================
// AUTH SERVICE CLASS
// ==========================================

class AuthService {
  /**
   * Normalize CM / marketing UTM fields from register payload (first-touch).
   */
  async _resolveUtmAttribution(data = {}) {
    const clip = (v, max = 128) => {
      const s = String(v == null ? '' : v).trim();
      return s ? s.slice(0, max) : null;
    };
    const utm_source = clip(data.utm_source || data.utmSource, 64);
    const utm_medium = clip(data.utm_medium || data.utmMedium, 64);
    const utm_campaign = clip(data.utm_campaign || data.utmCampaign, 128);
    const utm_content = clip(data.utm_content || data.utmContent, 128);

    let acquired_by_admin_id = null;
    const rawAdminId = data.acquiredByAdminId ?? data.acquired_by_admin_id;
    const parsedAdminId = Number(rawAdminId);
    if (Number.isInteger(parsedAdminId) && parsedAdminId > 0) {
      const admin = await db.select(TABLES.ADMINS, 'id', 'id = ? AND status = ?', [parsedAdminId, 'active']);
      if (admin) acquired_by_admin_id = parsedAdminId;
    } else if (
      String(utm_source || '').toLowerCase() === 'cm' &&
      /^\d+$/.test(String(utm_campaign || ''))
    ) {
      const campaignAdminId = Number(utm_campaign);
      const admin = await db.select(TABLES.ADMINS, 'id', 'id = ? AND status = ?', [campaignAdminId, 'active']);
      if (admin) acquired_by_admin_id = campaignAdminId;
    }

    if (!utm_source && !utm_medium && !utm_campaign && !utm_content && !acquired_by_admin_id) {
      return {};
    }

    return {
      utm_source,
      utm_medium,
      utm_campaign,
      utm_content,
      acquired_by_admin_id,
      utm_captured_at: moment().utc().format('YYYY-MM-DD HH:mm:ss'),
    };
  }

  /** Merge UTM only into empty columns on an existing user row. */
  _utmFirstTouchPatch(existingUser, utmFields) {
    if (!utmFields || !Object.keys(utmFields).length) return {};
    const patch = {};
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'acquired_by_admin_id']) {
      if (utmFields[key] != null && (existingUser[key] == null || existingUser[key] === '')) {
        patch[key] = utmFields[key];
      }
    }
    if (Object.keys(patch).length && utmFields.utm_captured_at && !existingUser.utm_captured_at) {
      patch.utm_captured_at = utmFields.utm_captured_at;
    }
    return patch;
  }

  /**
   * Register - Send OTP
   * Accepts mobile OR email as primary identifier
   */
  async register(data) {
    const { mobile, email, referralCode } = data;
    const utmFields = await this._resolveUtmAttribution(data);

    // Determine primary identifier for this registration step
    // If mobile is provided, we treat it as primary/mobile registration
    // If only email is provided, we treat it as email registration

    let identifier = mobile;
    let type = 'mobile';

    if (!mobile && email) {
      identifier = email;
      type = 'email';
    } else if (!mobile && !email) {
      throw new Error('Mobile or Email is required');
    } else if (mobile && email && !authSmsOtpEnabled && !vextroWhatsAppEnabled) {
      // Email-first mode: deliver OTP via email even if mobile is also supplied
      identifier = email;
      type = 'email';
    }

    assertAuthSmsOtpAllowed(type);

    // ==========================================
    // 🛡️ RISK ENGINE: SIGNUP VELOCITY & BLOCK (Phase 4)
    // ==========================================
    const ipAddress = data.ipAddress || 'unknown';
    const isBlocked = await riskService.isBlocked(ipAddress, 'ip');
    if (isBlocked.blocked) {
      throw new Error(`Access Denied: ${isBlocked.reason || 'This IP has been restricted.'}`);
    }

    const velocity = await riskService.checkVelocity('signup', ipAddress);
    if (!velocity.allowed) {
      throw new Error(velocity.reason);
    }

    // ==========================================
    // 🛡️ BLOOM FILTER: PRE-DB EXISTENCE CHECK
    // ==========================================
    const bfKey = type === 'mobile' ? bloomFilter.KEYS.MOBILE : bloomFilter.KEYS.EMAIL;
    const maybeExists = await bloomFilter.exists(bfKey, identifier);

    // Initial check (Fast path)
    let existingUser = null;
    if (maybeExists) {
      // If bloom filter says maybe, we must check DB to confirm
      if (type === 'mobile') {
        existingUser = await db.select(TABLES.USERS, '*', 'mobile = ?', [mobile]);
      } else {
        const normalizedRegEmail = normalizeEmail(email);
        existingUser = await db.select(TABLES.USERS, '*', 'email_normalized = ?', [normalizedRegEmail]);
      }
    }

    // Always enforce global uniqueness (customers + staff) for the primary identifier
    if (type === 'mobile') {
      if (!existingUser) {
        await assertMobileAvailable(mobile);
      }
    } else {
      if (!existingUser) {
        await assertEmailAvailable(email);
      }
    }

    // Block if already verified on this identifier
    if (type === 'mobile' && existingUser?.is_mobile_verified === 1) {
      throw new Error('Mobile number already registered');
    }
    if (type === 'email' && existingUser?.is_email_verified === 1) {
      // If they are logging in via register flow? 
      // Typically we block.
      if (existingUser.password) { // If implementation had passwords, different logic. Here OTP only.
        throw new Error('Email already registered. Please login.');
      }
      throw new Error('Email already registered');
    }

    let userId;

    if (existingUser) {
      // Re-registration for unverified user or linking?
      userId = existingUser.id;
      // Update the *other* field if provided (e.g. registered with email, now adding mobile)
      const updateData = { status: USER_STATUS.PENDING };
      if (email && type === 'mobile') {
        await assertEmailAvailable(email, { excludeUserId: userId });
        updateData.email = normalizeEmail(email);
      }
      if (mobile && type === 'email') {
        await assertMobileAvailable(mobile, { excludeUserId: userId });
        updateData.mobile = mobile;
      }
      // First-touch UTM: only fill empty attribution columns
      Object.assign(updateData, this._utmFirstTouchPatch(existingUser, utmFields));

      await db.update(TABLES.USERS, updateData, 'id = ?', [userId]);
    } else {
      // New user registration — also block if secondary contact is already taken
      if (email && type === 'mobile') {
        await assertEmailAvailable(email);
      }
      if (mobile && type === 'email') {
        await assertMobileAvailable(mobile);
      }

      const insertData = {
        uuid: generateUUID(),
        status: USER_STATUS.PENDING,
        is_mobile_verified: 0,
        is_email_verified: 0,
        mobile: mobile || null,
        email: email ? normalizeEmail(email) : null,
        referral_code: generateReferralCode(8),
        referred_by_code: referralCode || null,
        ...utmFields,
      };

      const result = await db.insert(TABLES.USERS, insertData);
      userId = result.insertId;
      await ensureCustomerCode(userId).catch((e) => console.error('[CustomerID] allocate failed:', e.message));
    }

    // Send OTP to the PRIMARY identifier for this request
    return generateAndStoreOTP(userId, identifier, type, OTP_TYPES.REGISTER);
  }

  /**
   * Verify Register OTP
   */
  async verifyRegisterOTP(identifier, otp, type = 'mobile') { // Default to mobile for backward compat if needed
    if (!identifier) throw new Error('Identifier required');

    // Detect type if not passed (simple check)
    if (identifier.includes('@')) type = 'email';

    const otpRecord = await verifyOTP(identifier, otp, type, OTP_TYPES.REGISTER);

    if (!otpRecord) {
      throw new Error('Invalid or expired OTP');
    }

    // Mark OTP as used
    await db.update(TABLES.OTPS, { is_used: 1 }, 'id = ?', [otpRecord.id]);

    // Activate user & Verified Flag
    const updateData = { status: USER_STATUS.ACTIVE };
    if (type === 'mobile') updateData.is_mobile_verified = 1;
    if (type === 'email') updateData.is_email_verified = 1;

    await db.update(TABLES.USERS, updateData, 'id = ?', [otpRecord.user_id]);

    try {
      const fraudDetectionService = require('../../../services/fraud/fraudDetectionService');
      await fraudDetectionService.evaluate({
        userId: otpRecord.user_id,
        stage: 'registration',
        context: { mobile: type === 'mobile' ? identifier : null },
      });
    } catch (fraudErr) {
      console.warn('[Auth] Fraud evaluate on register skipped:', fraudErr.message);
    }

    // ✅ UPDATE BLOOM FILTER: Mark as registered and verified
    if (type === 'mobile') {
      bloomFilter.add(bloomFilter.KEYS.MOBILE, identifier).catch(console.error);
    } else {
      bloomFilter.add(bloomFilter.KEYS.EMAIL, identifier).catch(console.error);
    }

    const user = await db.select(TABLES.USERS, '*', 'id = ?', [otpRecord.user_id]);

    // ✅ Handle Referral Linking (If user was referred)
    if (user.referred_by_code) {
      const referrer = await db.select(TABLES.USERS, 'id', 'referral_code = ?', [user.referred_by_code]);
      if (referrer) {
        // Check if link already exists
        const existingRef = await db.select('tbl_referrals', 'id', 'referred_id = ?', [user.id]);
        if (!existingRef) {
          await db.insert('tbl_referrals', {
            referrer_id: referrer.id,
            referred_id: user.id,
            status: 'pending'
          });
        }
      }
    }

    const { accessToken, refreshToken } = await generateTokens(user);

    // Create user profile if not exists
    const existingProfile = await db.select(TABLES.USER_PROFILES, 'id', 'user_id = ?', [user.id]);
    if (!existingProfile) {
      const profileData = { user_id: user.id };

      // If registered with email, sync to personal email
      if (type === 'email' && user.email) {
        profileData.personal_email = user.email;
        profileData.personal_email_verified = 1;
      }

      await db.insert(TABLES.USER_PROFILES, profileData);
    } else if (type === 'email' && user.email) {
      // If profile exists but email was just verified
      await db.update(TABLES.USER_PROFILES, {
        personal_email: user.email,
        personal_email_verified: 1
      }, 'user_id = ?', [user.id]);
    }

    // Fetch the profile to return it
    const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [user.id]);

    return {
      user: formatUserResponse(user),
      profile: profile ? {
        fullName: profile.full_name,
        personalEmail: profile.personal_email,
        personalEmailVerified: profile.personal_email_verified === 1,
        eligibilityStatus: profile.eligibility_status,
        maxLoanAmount: profile.max_loan_amount
      } : null,
      accessToken,
      refreshToken,
      expiresIn: jwtExpiresIn
    };
  }

  /**
   * Login - Send OTP
   */
  async login(identifier, ipAddress = 'unknown', attribution = {}) {
    if (!identifier) throw new Error('Mobile or Email required');
    const utmFields = await this._resolveUtmAttribution(attribution);
    const referralCode =
      attribution?.referralCode || attribution?.referral_code || null;

    // ==========================================
    // 🛡️ RISK ENGINE: LOGIN VELOCITY & BLOCK (Phase 4)
    // ==========================================
    const isBlocked = await riskService.isBlocked(ipAddress, 'ip');
    if (isBlocked.blocked) {
      throw new Error(`Access Denied: ${isBlocked.reason || 'This IP has been restricted.'}`);
    }

    const velocity = await riskService.checkVelocity('login', ipAddress);
    if (!velocity.allowed) {
      throw new Error(velocity.reason);
    }

    assertAuthSmsOtpAllowed(identifier.includes('@') ? 'email' : 'mobile');

    let type = 'mobile';
    let user = null;
    let loginIdentifier = identifier;

    if (identifier.includes('@')) {
      type = 'email';
      const normalized = normalizeEmail(identifier);
      if (!normalized) throw new Error('Valid email address is required');
      loginIdentifier = normalized;

      user = await db.query(
        `SELECT * FROM ${TABLES.USERS}
         WHERE email_normalized = ?
         LIMIT 1`,
        [normalized]
      );

      if (!user) {
        // Only map profile email → login when it is verified AND matches login email (or login email empty)
        const profileRow = await db.query(
          `SELECT p.user_id, p.personal_email_verified, u.email AS login_email
           FROM ${TABLES.USER_PROFILES} p
           INNER JOIN ${TABLES.USERS} u ON u.id = p.user_id
           WHERE p.personal_email_normalized = ?
           LIMIT 1`,
          [normalized]
        );

        if (profileRow?.user_id) {
          const loginEmail = normalizeEmail(profileRow.login_email);
          const canUseProfileLogin =
            profileRow.personal_email_verified === 1 &&
            (!loginEmail || loginEmail === normalized);

          if (canUseProfileLogin) {
            user = await db.select(TABLES.USERS, '*', 'id = ?', [profileRow.user_id]);
            if (user && !user.email) {
              await db.update(TABLES.USERS, { email: normalized }, 'id = ?', [user.id]);
              user.email = normalized;
            }
          }
        }
      }
    } else {
      loginIdentifier = String(identifier).replace(/\D/g, '').slice(-10);
      if (loginIdentifier.length !== 10) throw new Error('Valid 10-digit mobile required');
      user = await db.query(
        `SELECT * FROM ${TABLES.USERS}
         WHERE mobile IN (?, ?, ?, ?)
            OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(mobile, ''), '+', ''), '-', ''), ' ', ''), 10) = ?
         ORDER BY is_mobile_verified DESC, id ASC
         LIMIT 1`,
        [loginIdentifier, `+91${loginIdentifier}`, `91${loginIdentifier}`, `+91 ${loginIdentifier}`, loginIdentifier]
      );
    }

    if (!user && type === 'email') {
      const owner = await findEmailOwner(loginIdentifier, null);
      if (owner?.userId) {
        user = await db.select(TABLES.USERS, '*', 'id = ?', [owner.userId]);
      }
    }

    if (!user && type === 'mobile') {
      const { findMobileOwner } = require('../../../utils/identity/emailOwnership');
      const mobOwner = await findMobileOwner(loginIdentifier, null);
      if (mobOwner?.userId) {
        user = await db.select(TABLES.USERS, '*', 'id = ?', [mobOwner.userId]);
        if (user && (!user.mobile || user.mobile !== loginIdentifier)) {
          await db.update(TABLES.USERS, { mobile: loginIdentifier }, 'id = ?', [user.id]);
          user.mobile = loginIdentifier;
        }
      }
    }

    if (user && type === 'mobile' && user.mobile !== loginIdentifier) {
      await db.update(TABLES.USERS, { mobile: loginIdentifier }, 'id = ?', [user.id]);
      user.mobile = loginIdentifier;
    }

    let createdPendingUserId = null;
    if (!user) {
      // UNIFIED LOGIN FLOW: Create pending user if not found
      console.log(`[AUTH] User not found for ${loginIdentifier}. Creating pending user for unified login.`);

      const insertData = {
        uuid: generateUUID(),
        status: USER_STATUS.PENDING,
        is_mobile_verified: 0,
        is_email_verified: 0,
        mobile: type === 'mobile' ? loginIdentifier : null,
        email: type === 'email' ? normalizeEmail(loginIdentifier) : null,
        referral_code: generateReferralCode(8),
        referred_by_code: referralCode || null,
        ...utmFields,
      };

      const result = await db.insert(TABLES.USERS, insertData);
      await ensureCustomerCode(result.insertId).catch((e) => console.error('[CustomerID] allocate failed:', e.message));
      user = await db.select(TABLES.USERS, '*', 'id = ?', [result.insertId]);

      if (!user) throw new Error('Failed to create account. Please try again.');
      if (type === 'mobile') createdPendingUserId = result.insertId;
    }

    if (user.status === USER_STATUS.BLOCKED) {
      throw new Error('Your account has been blocked. Please contact support.');
    }

    const utmPatch = this._utmFirstTouchPatch(user, utmFields);
    if (Object.keys(utmPatch).length) {
      await db.update(TABLES.USERS, utmPatch, 'id = ?', [user.id]);
    }

    // Check Verification
    // Allow login for unverified users so they can verify via OTP
    // if (type === 'mobile' && !user.is_mobile_verified) {
    //   throw new Error('Mobile not verified. Please register again.');
    // }
    // if (type === 'email' && !user.is_email_verified) {
    //   throw new Error('Email not verified. Please register or login with valid credential.');
    // }

    if (isAccountLocked(user)) {
      throw new Error(`Account is locked. Try again in ${getRemainingLockTime(user)} minutes.`);
    }

    try {
      const { expiresIn, channel } = await generateAndStoreOTP(user.id, loginIdentifier, type, OTP_TYPES.LOGIN);

      return {
        identifier: loginIdentifier,
        type,
        channel: channel || (type === 'mobile' ? (vextroWhatsAppEnabled ? 'whatsapp' : 'sms') : 'email'),
        twoFactorEnabled: user.two_factor_enabled === 1,
        expiresIn
      };
    } catch (otpErr) {
      if (createdPendingUserId) {
        await cleanupFailedMobilePendingUser(createdPendingUserId).catch((cleanupErr) => {
          console.error('[AUTH] Failed to clean pending user after OTP error:', cleanupErr.message);
        });
      }
      throw otpErr;
    }
  }

  /**
   * Helper to check and increment 2FA rate limits in Redis
   */
  async _check2FARateLimit(userId) {
    const key = `auth:2fa_attempts:${userId}`;
    const attempts = await redis.get(key) || 0;

    if (parseInt(attempts) >= 3) {
      throw new Error('Too many failed 2FA attempts. Please try again in 15 minutes.');
    }

    // Increment and set expiry (15m)
    await redis.incr(key);
    if (parseInt(attempts) === 0) {
      await redis.expire(key, 900); // 15 minutes
    }
  }

  async _clear2FARateLimit(userId) {
    await redis.del(`auth:2fa_attempts:${userId}`);
  }

  /**
   * Verify Login OTP
   */
  async verifyLoginOTP(identifier, otp, twoFactorToken = null) {
    let type = 'mobile';
    let loginIdentifier = identifier;
    if (identifier.includes('@')) {
      type = 'email';
      loginIdentifier = normalizeEmail(identifier);
      if (!loginIdentifier) throw new Error('Valid email address is required');
    } else {
      loginIdentifier = String(identifier).replace(/\D/g, '').slice(-10);
    }

    const otpRecord = await verifyOTP(loginIdentifier, otp, type, OTP_TYPES.LOGIN);

    if (!otpRecord) {
      // Increment login attempts and check for lock
      let where = 'mobile = ?';
      if (type === 'email') where = 'email_normalized = ?';

      await db.queryAll(
        `UPDATE ${TABLES.USERS} SET login_attempts = login_attempts + 1 WHERE ${where}`,
        [loginIdentifier]
      );

      const user = await db.select(
        TABLES.USERS,
        'login_attempts',
        type === 'email' ? 'email_normalized = ?' : 'mobile = ?',
        [loginIdentifier]
      );
      if (user?.login_attempts >= MAX_LOGIN_ATTEMPTS) {
        await db.update(TABLES.USERS, {
          locked_until: moment().utc().add(LOCK_DURATION_MINUTES, 'minutes').format('YYYY-MM-DD HH:mm:ss')
        }, type === 'email' ? 'email_normalized = ?' : 'mobile = ?', [loginIdentifier]);
        throw new Error(`Too many failed attempts. Account locked for ${LOCK_DURATION_MINUTES} minutes.`);
      }

      throw new Error('Invalid or expired OTP');
    }

    const user = await db.select(TABLES.USERS, '*', 'id = ?', [otpRecord.user_id]);
    if (!user) {
      throw new Error('Account not found. Please request a new OTP.');
    }

    // OTP must belong to the same user that requested it (prevents cross-account login)
    if (Number(otpRecord.user_id) !== Number(user.id)) {
      throw new Error('Invalid or expired OTP');
    }

    // 🔥 SECURITY: Enforce 2FA if enabled
    if (user.two_factor_enabled) {
      if (!twoFactorToken) {
        throw new Error('2FA token required');
      }

      await this._check2FARateLimit(user.id);

      const check = verifyTotpDetailed(user.two_factor_secret, twoFactorToken, user.totp_last_step);
      if (!check.ok) {
        throw new Error('Invalid 2FA token');
      }
      await db.update(TABLES.USERS, {
        two_factor_secret: sealIfPlain(user.two_factor_secret),
        totp_last_step: check.step,
      }, 'id = ?', [user.id]);

      // Success - clear rate limit
      await this._clear2FARateLimit(user.id);
    }

    // Mark OTP as used
    await db.update(TABLES.OTPS, { is_used: 1 }, 'id = ?', [otpRecord.id]);

    // Auto-verify user if they successfully logged in with OTP
    const userUpdateData = {
      login_attempts: 0,
      locked_until: null,
      last_login: moment().utc().format('YYYY-MM-DD HH:mm:ss')
    };

    if (type === 'mobile' && !user.is_mobile_verified) {
      userUpdateData.is_mobile_verified = 1;
      // UNIFIED LOGIN: If new user, mark as ACTIVE
      if (user.status === USER_STATUS.PENDING) {
        userUpdateData.status = USER_STATUS.ACTIVE;
      }
    }
    if (type === 'email' && !user.is_email_verified) {
      userUpdateData.is_email_verified = 1;
      // UNIFIED LOGIN: If new user, mark as ACTIVE
      if (user.status === USER_STATUS.PENDING) {
        userUpdateData.status = USER_STATUS.ACTIVE;
      }
    }

    await db.update(TABLES.USERS, userUpdateData, 'id = ?', [user.id]);

    const freshUser = await db.select(TABLES.USERS, '*', 'id = ?', [user.id]);

    // Sync profile after credential verification (unified login + returning users)
    let profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [freshUser.id]);
    if (!profile) {
      const profileData = { user_id: freshUser.id };
      if (type === 'email' && freshUser.email) {
        profileData.personal_email = normalizeEmail(freshUser.email);
        profileData.personal_email_verified = 1;
      }
      if (type === 'mobile' && freshUser.mobile) {
        profileData.mobile = freshUser.mobile;
      }
      await db.insert(TABLES.USER_PROFILES, profileData);
      profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [freshUser.id]);
    } else {
      const profilePatch = {};
      if (type === 'email' && freshUser.email && freshUser.is_email_verified) {
        const loginEmail = normalizeEmail(freshUser.email);
        const profileEmail = normalizeEmail(profile.personal_email);
        if (!profileEmail || profileEmail === loginEmail) {
          profilePatch.personal_email = loginEmail;
          profilePatch.personal_email_verified = 1;
        }
      }
      if (type === 'mobile' && freshUser.mobile && freshUser.is_mobile_verified) {
        if (!profile.mobile || profile.mobile === freshUser.mobile) {
          profilePatch.mobile = freshUser.mobile;
        }
      }
      if (Object.keys(profilePatch).length) {
        await db.update(TABLES.USER_PROFILES, profilePatch, 'user_id = ?', [freshUser.id]);
        profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [freshUser.id]);
      }
    }

    const { accessToken, refreshToken } = await generateTokens(freshUser);

    return {
      user: formatUserResponse(freshUser),
      profile: profile ? {
        fullName: profile.full_name,
        personalEmail: profile.personal_email,
        personalEmailVerified: profile.personal_email_verified === 1,
        eligibilityStatus: profile.eligibility_status,
        maxLoanAmount: profile.max_loan_amount
      } : null,
      accessToken,
      refreshToken,
      expiresIn: jwtExpiresIn
    };
  }

  /**
   * Resend OTP
   */
  async resendOTP(identifier, otpType) {
    if (!Object.values(OTP_TYPES).includes(otpType)) {
      throw new Error('Invalid OTP type');
    }

    let type = 'mobile';
    let lookupIdentifier = identifier;
    let where = 'mobile = ?';
    if (identifier && identifier.includes('@')) {
      type = 'email';
      lookupIdentifier = normalizeEmail(identifier);
      where = 'email_normalized = ?';
    }

    if (otpType === OTP_TYPES.LOGIN || otpType === OTP_TYPES.REGISTER) {
      assertAuthSmsOtpAllowed(type);
    }

    // Rate limiting
    let rateLimitWhere = 'otp_type = ? AND created_at > DATE_SUB(NOW(), INTERVAL 15 MINUTE)';
    if (type === 'mobile') rateLimitWhere += ' AND mobile = ?';
    else rateLimitWhere += ' AND email = ?';

    const recentOTPs = await db.queryAll(
      `SELECT COUNT(*) as count FROM ${TABLES.OTPS} WHERE ${rateLimitWhere}`,
      [otpType, lookupIdentifier]
    );

    if (recentOTPs[0].count >= 3) {
      throw new Error('Too many OTP requests. Please try again later.');
    }

    const user = await db.select(TABLES.USERS, '*', where, [lookupIdentifier]);
    if (!user) {
      throw new Error('User not found');
    }

    return generateAndStoreOTP(user.id, lookupIdentifier, type, otpType);
  }

  /**
   * Check Availability
   * Returns true if the identifier is already registered and verified
   */
  async checkAvailability(identifier, excludeUserId = null) {
    if (!identifier) throw new Error('Identifier required');

    let type = 'mobile';
    if (identifier.includes('@')) type = 'email';

    if (type === 'mobile') {
      const existsForOther = await isMobileRegisteredForOtherUser(identifier, excludeUserId);
      return { exists: existsForOther };
    }

    const normalized = normalizeEmail(identifier);
    if (!normalized) return { exists: false };

    const existsForOther = await isEmailRegisteredForOtherUser(normalized, excludeUserId);
    return { exists: existsForOther };
  }

  // ... (Rest of AuthService methods - Refresh, Logout, 2FA, UpdateProfile, GetCurrentUser)
  // These rely on userId or Refresh Token so they are mostly agnostic to mobile/email
  // Except setup2FA which handles user.email || user.mobile

  /**
   * Refresh Token
   * Implements Redis-based session management and Rotation
   */
  async refreshToken(refreshToken) {
    if (!refreshToken) {
      throw new Error('Refresh token required');
    }

    // 1. Check Redis for active session (Fast path)
    const sessionKey = `auth:session:${refreshToken}`;
    const sessionStr = await redis.get(sessionKey);
    
    let decoded;
    try {
      decoded = verifyRefreshToken(refreshToken);
    } catch (e) {
      // If JWT is invalid but session exists, something is wrong
      await redis.del(sessionKey);
      throw new Error('Invalid or expired refresh token');
    }

    if (!decoded) {
      await redis.del(sessionKey);
      throw new Error('Invalid or expired refresh token');
    }

    const { userId, isAdmin, sessionId: decodedSessionId } = decoded;
    const idColumn = isAdmin ? 'admin_id' : 'user_id';
    const session = sessionStr
      ? typeof sessionStr === 'string'
        ? JSON.parse(sessionStr)
        : sessionStr
      : null;
    const sessionId = decodedSessionId || session?.sessionId;

    if (sessionId) {
      const sessionOk = await sessionService.isSessionActive(userId, isAdmin, sessionId);
      if (!sessionOk) {
        throw new Error('Session expired. Logged in elsewhere.');
      }
    } else {
      throw new Error('Session expired. Please log in again.');
    }

    const fetchPrincipal = async () => {
      if (isAdmin) {
        const row = await db.query(
          `SELECT a.*, COALESCE(r.role_code, a.role, 'admin') as role_code
           FROM ${TABLES.ADMINS} a
           LEFT JOIN tbl_roles r ON a.role_id = r.id
           WHERE a.id = ? AND a.status = ?`,
          [userId, 'active']
        );
        if (!row) throw new Error('Admin not found or inactive');
        return row;
      }
      const row = await db.select(TABLES.USERS, '*', 'id = ? AND status = ?', [userId, 'active']);
      if (!row) throw new Error('User not found or inactive');
      return row;
    };

    const rotateAndIssue = async () => {
      await redis.del(sessionKey);
      await db.update(TABLES.REFRESH_TOKENS, { is_revoked: 1 }, 'token = ?', [refreshToken]);
      const user = await fetchPrincipal();
      const tokens = await generateTokens(user, isAdmin, {
        rotate: true,
        existingSessionId: sessionId,
      });
      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: jwtExpiresIn,
      };
    };

    // 🔥 REFRESH TOKEN ROTATION & REUSE DETECTION
    if (!sessionStr) {
      const tokenInDb = await db.select(TABLES.REFRESH_TOKENS, '*', 'token = ?', [refreshToken]);
      if (tokenInDb && tokenInDb.is_revoked) {
        console.error(`[SECURITY] Refresh token reuse detected for ${idColumn}: ${userId}. Revoking all sessions.`);
        await db.update(TABLES.REFRESH_TOKENS, { is_revoked: 1 }, `${idColumn} = ?`, [userId]);
        throw new Error('Session expired or compromised');
      }
      // Valid in DB but missing from Redis (deploy / legacy admin login) — allow refresh once
      if (tokenInDb && !tokenInDb.is_revoked) {
        const expiresAt = moment.utc(tokenInDb.expires_at);
        if (expiresAt.isAfter(moment.utc())) {
          console.warn(`[AUTH] Rehydrating refresh session from DB for ${idColumn}:${userId}`);
          return rotateAndIssue();
        }
      }
      throw new Error('Session expired. Please log in again.');
    }

    return rotateAndIssue();
  }

  async logout(refreshToken) {
    if (refreshToken) {
      await redis.del(`auth:session:${refreshToken}`);
      await db.update(TABLES.REFRESH_TOKENS, { is_revoked: 1 }, 'token = ?', [refreshToken]);

      try {
        const decoded = verifyRefreshToken(refreshToken);
        if (decoded?.userId != null) {
          const active = await sessionService.getActiveSession(decoded.userId, !!decoded.isAdmin);
          if (active?.refreshToken === refreshToken) {
            await sessionService.clearActiveSession(decoded.userId, !!decoded.isAdmin);
          }
        }
      } catch {
        /* ignore invalid token on logout */
      }
    }
    return { success: true };
  }

  async setup2FA(userId) {
    const user = await db.select(TABLES.USERS, '*', 'id = ?', [userId]);
    if (user.two_factor_enabled) throw new Error('2FA is already enabled');

    const { secret, otpauthUrl } = generate2FASecret(user.email || user.mobile);
    const qrCode = await generate2FAQRCode(otpauthUrl);
    await db.update(TABLES.USERS, { two_factor_secret: sealIfPlain(secret) }, 'id = ?', [userId]);
    return { secret, qrCode, message: 'Scan the QR code with your authenticator app, then verify with a token' };
  }

  async verify2FA(userId, token) {
    const user = await db.select(TABLES.USERS, '*', 'id = ?', [userId]);
    if (!user || (!user.two_factor_secret && !user.temp_two_factor_secret)) {
      throw new Error('Please setup 2FA first');
    }

    const secret = user.two_factor_secret || user.temp_two_factor_secret;

    await this._check2FARateLimit(userId);

    const check = verifyTotpDetailed(secret, token, user.totp_last_step);

    if (!check.ok) {
      throw new Error('Invalid 2FA token');
    }

    // Success - clear rate limit and enable 2FA
    await this._clear2FARateLimit(userId);

    await db.update(TABLES.USERS, {
      two_factor_enabled: 1,
      two_factor_secret: sealIfPlain(secret),
      temp_two_factor_secret: null,
      totp_last_step: check.step,
    }, 'id = ?', [userId]);

    return { success: true };
  }

  async disable2FA(userId, token) {
    const user = await db.select(TABLES.USERS, '*', 'id = ?', [userId]);
    if (!user.two_factor_enabled) throw new Error('2FA is not enabled');
    if (!verify2FAToken(user.two_factor_secret, token)) throw new Error('Invalid 2FA token');

    await db.update(TABLES.USERS, { two_factor_enabled: 0, two_factor_secret: null }, 'id = ?', [userId]);
    return { success: true };
  }

  /**
   * Send OTP for personal email verification
   */
  async sendPersonalEmailVerificationOTP(userId, providedEmail = null) {
    let profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [userId]);

    // Fallback if profile doesn't exist
    if (!profile) {
      await db.insert(TABLES.USER_PROFILES, { user_id: userId });
      profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [userId]);
    }

    const normalizedProvided = providedEmail ? normalizeEmail(providedEmail) : null;
    if (normalizedProvided && !isValidEmail(normalizedProvided)) {
      throw new Error('Please enter a valid email address.');
    }
    const normalizedCurrent = normalizeEmail(profile.personal_email);

    // Same email already verified (repeat loan / previous application) — no OTP needed
    if (
      normalizedProvided &&
      normalizedProvided === normalizedCurrent &&
      profile.personal_email_verified === 1
    ) {
      return { success: true, alreadyVerified: true, message: 'Personal email is already verified.' };
    }

    let emailToVerify = normalizedProvided || normalizedCurrent;

    if (!emailToVerify) {
      const user = await db.select(TABLES.USERS, 'email, is_email_verified', 'id = ?', [userId]);
      if (user && user.email) {
        emailToVerify = normalizeEmail(user.email);
      }
    }

    if (!emailToVerify) {
      throw new Error('Personal email not found in profile. Please update profile first.');
    }

    await assertPersonalEmailAvailableForUser(userId, emailToVerify);

    if (
      !normalizedProvided &&
      profile.personal_email_verified === 1 &&
      normalizedCurrent === emailToVerify
    ) {
      return { success: true, alreadyVerified: true, message: 'Personal email is already verified.' };
    }

    // Check if it matches registration/account email and auto-verify
    const user = await db.select(TABLES.USERS, 'email, is_email_verified', 'id = ?', [userId]);
    if (user && user.is_email_verified && normalizeEmail(user.email) === emailToVerify) {
      await db.update(
        TABLES.USER_PROFILES,
        { personal_email: emailToVerify, personal_email_verified: 1 },
        'user_id = ?',
        [userId]
      );
      if (normalizeEmail(user.email) !== emailToVerify) {
        await db.update(
          TABLES.USERS,
          { email: emailToVerify, is_email_verified: 1 },
          'id = ?',
          [userId]
        );
      }
      return {
        success: true,
        alreadyVerified: true,
        autoVerified: true,
        message: 'Personal email verified automatically',
      };
    }

    // Do not write personal_email to profile until OTP is confirmed (avoids cross-account bleed).
    return generateAndStoreOTP(userId, emailToVerify, 'email', OTP_TYPES.VERIFY_PERSONAL_EMAIL);
  }

  /**
   * Verify personal email OTP
   */
  async verifyPersonalEmailOTP(userId, otp) {
    const otpRecord = await db.query(
      `SELECT id, email, otp, attempts FROM ${TABLES.OTPS}
       WHERE user_id = ? AND otp_type = ? AND is_used = 0 AND expires_at > UTC_TIMESTAMP()
       ORDER BY id DESC LIMIT 1`,
      [userId, OTP_TYPES.VERIFY_PERSONAL_EMAIL]
    );

    if (!otpRecord) {
      throw new Error('Invalid or expired OTP');
    }

    if (otpRecord.attempts >= MAX_OTP_ATTEMPTS) {
      throw new Error('Maximum OTP attempts exceeded. Please request a new OTP.');
    }

    if (otpRecord.otp !== otp) {
      await db.update(TABLES.OTPS, { attempts: otpRecord.attempts + 1 }, 'id = ?', [otpRecord.id]);
      throw new Error('Invalid or expired OTP');
    }

    const emailToVerify = normalizeEmail(otpRecord.email);
    if (!emailToVerify) {
      throw new Error('Personal email not found.');
    }

    await assertPersonalEmailAvailableForUser(userId, emailToVerify);

    await db.update(TABLES.OTPS, { is_used: 1 }, 'id = ?', [otpRecord.id]);

    await db.update(
      TABLES.USER_PROFILES,
      { personal_email: emailToVerify, personal_email_verified: 1 },
      'user_id = ?',
      [userId]
    );

    await db.update(
      TABLES.USERS,
      { email: emailToVerify, is_email_verified: 1 },
      'id = ?',
      [userId]
    );

    return { success: true, message: 'Personal email verified successfully' };
  }

  /**
   * Send OTP for mobile verification (for email users)
   */
  async sendMobileVerificationOTP(userId, mobile) {
    if (!mobile) throw new Error('Mobile number is required');
    if (!/^[6-9]\d{9}$/.test(mobile)) throw new Error('Invalid mobile number');

    const user = await db.select(TABLES.USERS, '*', 'id = ?', [userId]);
    if (!user) throw new Error('User not found');

    if (user.is_mobile_verified && user.mobile === mobile) {
      return { success: true, alreadyVerified: true, message: 'Mobile number is already verified.' };
    }

    await assertNoVerifiedMobileOwner(userId, mobile);

    // Pending number lives only in the OTP record until confirmed (avoids stale claims).
    return generateAndStoreOTP(userId, mobile, 'mobile', OTP_TYPES.VERIFY_MOBILE);
  }

  /**
   * Verify mobile OTP
   */
  async verifyMobileOTP(userId, otp) {
    const pending = await db.query(
      `SELECT mobile FROM ${TABLES.OTPS}
       WHERE user_id = ? AND otp_type = ? AND is_used = 0 AND expires_at > UTC_TIMESTAMP()
       ORDER BY id DESC LIMIT 1`,
      [userId, OTP_TYPES.VERIFY_MOBILE]
    );
    const mobile = pending?.mobile;
    if (!mobile) {
      throw new Error('Invalid or expired OTP');
    }

    const otpRecord = await verifyOTP(mobile, otp, 'mobile', OTP_TYPES.VERIFY_MOBILE);
    if (!otpRecord || Number(otpRecord.user_id) !== Number(userId)) {
      throw new Error('Invalid or expired OTP');
    }

    await assertNoVerifiedMobileOwner(userId, mobile);

    // Mark OTP as used
    await db.update(TABLES.OTPS, { is_used: 1 }, 'id = ?', [otpRecord.id]);

    await releaseStaleMobileClaims(userId, mobile);

    await db.update(TABLES.USERS, { mobile, is_mobile_verified: 1 }, 'id = ?', [userId]);

    const profile = await db.select(TABLES.USER_PROFILES, 'id, mobile', 'user_id = ?', [userId]);
    if (profile) {
      await db.update(TABLES.USER_PROFILES, { mobile }, 'user_id = ?', [userId]);
    } else {
      await db.insert(TABLES.USER_PROFILES, { user_id: userId, mobile });
    }

    return { success: true, message: 'Mobile number verified successfully' };
  }

  /** Send OTP to customer mobile for Digitap CRIF bureau consent (staff-triggered). */
  async sendCrifConsentOtp(userId, mobile) {
    const digits = String(mobile || '').replace(/\D/g, '');
    const normalized = digits.length >= 10 ? digits.slice(-10) : digits;
    if (!/^[6-9]\d{9}$/.test(normalized)) {
      throw new Error('Valid 10-digit customer mobile required for CRIF OTP');
    }
    const result = await generateAndStoreOTP(userId, normalized, 'mobile', OTP_TYPES.CRIF_CONSENT, {
      expiryMinutes: 10,
    });
    console.info(`[CRIF-OTP] Sent consent OTP to mobile ending ${normalized.slice(-4)} (userId=${userId})`);
    return { mobile: normalized, expiresIn: result.expiresIn, reused: result.reused || false };
  }

  /** Verify CRIF consent OTP (optional audit — Digitap validates OTP on their side). */
  async verifyCrifConsentOtp(mobile, otp, { consume = false } = {}) {
    const digits = String(mobile || '').replace(/\D/g, '');
    const normalized = digits.length >= 10 ? digits.slice(-10) : digits;
    const otpRecord = await verifyOTP(normalized, otp, 'mobile', OTP_TYPES.CRIF_CONSENT);
    if (!otpRecord) {
      const pending = await db.query(
        `SELECT id, expires_at, is_used, attempts
         FROM ${TABLES.OTPS}
         WHERE otp_type = ? AND mobile = ?
         ORDER BY id DESC LIMIT 1`,
        [OTP_TYPES.CRIF_CONSENT, normalized]
      );
      if (pending?.is_used === 1) {
        throw new Error('CRIF consent OTP already used — click Send OTP again for a fresh code');
      }
      if (pending && pending.expires_at && !moment.utc(pending.expires_at).isAfter(moment.utc())) {
        throw new Error('CRIF consent OTP expired — click Send OTP again');
      }
      if (pending?.attempts >= MAX_OTP_ATTEMPTS) {
        throw new Error('Maximum OTP attempts exceeded — click Send OTP again');
      }
      throw new Error('Invalid CRIF consent OTP — use the code from the Immediate Salary SMS sent to the customer');
    }
    if (consume) {
      await db.update(TABLES.OTPS, { is_used: 1 }, 'id = ?', [otpRecord.id]);
    }
    return { verified: true, otp: otpRecord.otp };
  }

  async updateProfile(userId, profileData) {
    const allowedFields = ['full_name', 'personal_email', 'company_name', 'company_type', 'current_job_joining_date', 'work_experience_start_date', 'employment_type', 'pancard'];
    const updateData = {};
    Object.keys(profileData).forEach(key => {
      if (allowedFields.includes(key) && profileData[key] !== undefined) {
        updateData[key] = profileData[key];
      }
    });

    // F10: freeze verified PAN — do not allow overwrite while pancard_verified=1
    if (updateData.pancard !== undefined) {
      const existingPan = await db.select(
        TABLES.USER_PROFILES,
        'pancard, pancard_verified',
        'user_id = ?',
        [userId]
      );
      if (existingPan && Number(existingPan.pancard_verified) === 1) {
        const next = String(updateData.pancard || '')
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '');
        const prev = String(existingPan.pancard || '')
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '');
        if (next && prev && next !== prev) {
          throw new Error(
            'Verified PAN cannot be changed. Contact support for identity correction.'
          );
        }
        if (next === prev || !next) {
          delete updateData.pancard;
        }
      }
    }

    // Auto-verify if personal email matches verified registration email
    if (updateData.personal_email) {
      updateData.personal_email = await assertPersonalEmailAvailableForUser(userId, updateData.personal_email);
      const user = await db.select(TABLES.USERS, 'email, is_email_verified', 'id = ?', [userId]);
      if (
        user &&
        user.is_email_verified &&
        normalizeEmail(user.email) === updateData.personal_email
      ) {
        updateData.personal_email_verified = 1;
      } else {
        const existing = await db.select(
          TABLES.USER_PROFILES,
          'personal_email_verified, personal_email',
          'user_id = ?',
          [userId]
        );
        const sameEmail =
          existing &&
          normalizeEmail(existing.personal_email) === updateData.personal_email &&
          existing.personal_email_verified === 1;
        updateData.personal_email_verified = sameEmail ? 1 : 0;
      }
    }

    if (Object.keys(updateData).length === 0) return { message: 'No valid fields to update' };

    const existingProfile = await db.select(TABLES.USER_PROFILES, 'id', 'user_id = ?', [userId]);
    if (!existingProfile) {
      await db.insert(TABLES.USER_PROFILES, { user_id: userId, ...updateData });
    } else {
      await db.update(TABLES.USER_PROFILES, updateData, 'user_id = ?', [userId]);
    }
    return this.getCurrentUser(userId);
  }

  async getCurrentUser(userId) {
    const USER_COLUMNS =
      'id, uuid, mobile, email, is_email_verified, is_mobile_verified, role, referral_code, two_factor_enabled, status, last_login, created_at';
    const PROFILE_COLUMNS =
      'full_name, personal_email, personal_email_verified, office_email, office_email_verified, pancard, eligibility_status, max_loan_amount, max_tenure_days, company_name, company_type, current_job_joining_date, work_experience_start_date, employment_type';
    const PAN_COLUMNS =
      'wf_status, wf_reason_code, wf_customer_message, wf_retry_count, wf_max_retry, wf_editable_fields';

    const [user, profile, panData] = await Promise.all([
      db.select(TABLES.USERS, USER_COLUMNS, 'id = ?', [userId]),
      db.select(TABLES.USER_PROFILES, PROFILE_COLUMNS, 'user_id = ?', [userId]),
      db.select(
        'tbl_pan_verifications',
        PAN_COLUMNS,
        'user_id = ? ORDER BY id DESC LIMIT 1',
        [userId]
      ),
    ]);

    if (!user) throw new Error('Not Registered');
    // If user's login email is verified and matches profile email, mark profile as verified
    let isPersonalEmailVerified = profile?.personal_email_verified === 1;
    if (
      profile &&
      user.is_email_verified === 1 &&
      normalizeEmail(user.email) === normalizeEmail(profile.personal_email) &&
      !isPersonalEmailVerified
    ) {
      isPersonalEmailVerified = true;
      db.update(TABLES.USER_PROFILES, { personal_email_verified: 1 }, 'user_id = ?', [userId]).catch(console.error);
    }

    return {
      user: formatUserResponse(user),
      profile: profile ? {
        fullName: profile.full_name,
        personalEmail: profile.personal_email,
        personalEmailVerified: isPersonalEmailVerified,
        officeEmail: profile.office_email || null,
        officeEmailVerified: profile.office_email_verified === 1,
        pancard: profile.pancard || null,
        eligibilityStatus: profile.eligibility_status,
        maxLoanAmount: profile.max_loan_amount,
        maxTenureDays: profile.max_tenure_days,
        companyName: profile.company_name,
        companyType: profile.company_type,
        currentJobJoiningDate: profile.current_job_joining_date,
        workExperienceStartDate: profile.work_experience_start_date,
        employmentType: profile.employment_type,
        // PAN Workflow Status
        wf_status: panData?.wf_status || null,
        wf_reason_code: panData?.wf_reason_code || null,
        wf_customer_message: panData?.wf_customer_message || null,
        wf_retry_count: panData?.wf_retry_count || 0,
        wf_max_retry: panData?.wf_max_retry || 3,
        wf_editable_fields: panData?.wf_editable_fields
          ? safeJsonParse(panData.wf_editable_fields)
          : null
      } : null
    };
  }

  /**
   * Get Referral Stats for User
   */
  /** Issue access + refresh tokens with Redis session (customer or admin). */
  async issueSessionTokens(user, isAdmin = false) {
    return generateTokens(user, isAdmin);
  }

  async getReferralStats(userId) {
    const user = await db.select(TABLES.USERS, 'id, referral_code', 'id = ?', [userId]);
    if (!user) throw new Error('User not found');

    let referralCode = user.referral_code;
    if (!referralCode) {
      referralCode = generateReferralCode(8);
      await db.update(TABLES.USERS, { referral_code: referralCode }, 'id = ?', [userId]);
    }

    const referrals = await db.queryAll(`
      SELECT r.status, r.discount_amount, r.created_at, up.full_name
      FROM tbl_referrals r
      JOIN tbl_user_profiles up ON r.referred_id = up.user_id
      WHERE r.referrer_id = ?
      ORDER BY r.created_at DESC
    `, [userId]);

    const stats = {
      referral_code: referralCode,
      total_referrals: referrals.length,
      rewarded_referrals: referrals.filter(r => r.status === 'rewarded').length,
      total_earned: referrals.reduce((sum, r) => sum + (r.status === 'rewarded' ? parseFloat(r.discount_amount) : 0), 0),
      referral_history: referrals
    };

    return stats;
  }
}

const authService = new AuthService();
authService.SMS_OTP_UNAVAILABLE = SMS_OTP_UNAVAILABLE;
module.exports = authService;
