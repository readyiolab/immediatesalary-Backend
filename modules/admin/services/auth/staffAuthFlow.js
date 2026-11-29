const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const authService = require('../../../auth/services/authService');
const { permissionService } = require('../roles/permissionService');
const { jwtExpiresIn } = require('../../../../config/dotenvConfig');
const { sendEmailOTP } = require('../../../../services/notification/notificationService');
const security = require('./staffSecurityService');

const GENERIC_LOGIN_ERROR = 'Incorrect email or password. Please try again.';

async function adminPayload(admin) {
  const roleCode = String(admin.role_code || admin.role || 'admin').trim().toLowerCase().replace(/\s+/g, '_');
  const payload = {
    id: admin.id,
    uuid: admin.uuid,
    fullName: admin.full_name,
    email: admin.email,
    mobile: admin.mobile,
    role: roleCode,
    role_code: roleCode,
    roleName: admin.role_name,
  };
  const bucketPromise = roleCode === 'credit_manager'
    ? require('../allocation/creditBucketAdminService').getCreditManagerBucketFlags(admin.id)
    : Promise.resolve(null);
  const [bucketFlags, effectivePermissions] = await Promise.all([
    bucketPromise,
    permissionService.getEffectivePermissionsForAdmin(admin.id, admin.role_id),
  ]);
  if (bucketFlags) payload.creditBuckets = bucketFlags;
  const { permissions, has_custom_permissions } = effectivePermissions;
  payload.permissions = permissions;
  payload.has_custom_permissions = has_custom_permissions;
  payload.twoFactorEnabled = Number(admin.two_factor_enabled) === 1;
  return payload;
}

async function issueFullSession(admin, req, method, requestContext = null) {
  if (admin.status && String(admin.status).toLowerCase() !== 'active') {
    throw Object.assign(new Error('Your admin account is inactive. Please contact your super admin.'), {
      status: 403,
    });
  }

  // Concurrently issue tokens, resolve context, and build admin payload
  const [tokens, resolvedContext, adminData] = await Promise.all([
    authService.issueSessionTokens(admin, true),
    requestContext ? Promise.resolve(requestContext) : security.contextFromRequest(req),
    adminPayload(admin),
  ]);
  const { accessToken, refreshToken } = tokens;
  const ctx = resolvedContext;

  // Background the audit and session bookkeeping so the HTTP response is instantaneous
  (async () => {
    try {
      const [recorded, flags] = await Promise.all([
        security.recordSession(admin, accessToken, ctx, method),
        security.riskForAdmin(admin.id, ctx.ip, ctx.device),
      ]);
      if (flags.includes('new_device') || flags.includes('new_ip')) {
        security.recordAudit({
          ...ctx,
          adminId: admin.id,
          accountLabel: security.maskAccount(admin.email || admin.username),
          roleCode: admin.role_code,
          eventType: 'NEW_DEVICE_DETECTED',
          outcome: 'success',
          authMethod: method,
          sessionRef: recorded?.sessionRef,
          riskFlags: flags,
        }).catch(() => {});
      }
      if (flags.includes('repeated_failures') || flags.includes('location_change')) {
        security.recordAudit({
          ...ctx,
          adminId: admin.id,
          accountLabel: security.maskAccount(admin.email || admin.username),
          roleCode: admin.role_code,
          eventType: 'SUSPICIOUS_LOGIN',
          outcome: 'success',
          authMethod: method,
          sessionRef: recorded?.sessionRef,
          riskFlags: flags,
        }).catch(() => {});
      }
      security.recordAudit({
        ...ctx,
        adminId: admin.id,
        accountLabel: security.maskAccount(admin.email || admin.username),
        roleCode: admin.role_code,
        eventType: method === 'password' ? 'LOGIN_SUCCESS' : 'TWO_FACTOR_SUCCESS',
        outcome: 'success',
        authMethod: method === 'password' ? 'password' : 'password+2fa',
        twoFactorMethod: method === 'password' ? null : method,
        sessionRef: recorded?.sessionRef,
        riskFlags: flags,
      }).catch(() => {});
      if (method === 'recovery') {
        security.recordAudit({
          ...ctx,
          adminId: admin.id,
          accountLabel: security.maskAccount(admin.email),
          roleCode: admin.role_code,
          eventType: 'RECOVERY_CODE_USED',
          outcome: 'success',
          twoFactorMethod: 'recovery',
          sessionRef: recorded?.sessionRef,
        }).catch(() => {});
      }
    } catch (e) {
      console.warn('[StaffAuthFlow] Non-blocking session record error:', e.message);
    }
  })();

  return {
    step: 'authenticated',
    admin: adminData,
    accessToken,
    refreshToken,
    expiresIn: jwtExpiresIn,
  };
}

async function completePasswordLogin(admin, req, existingContext = null) {
  const [, policy] = await Promise.all([
    db.update(TABLES.ADMINS, { last_login: new Date() }, 'id = ?', [admin.id]),
    security.loadPolicy(admin.role_id, admin.role_code),
    security.clearFailures(admin.email || admin.username),
  ]);
  const step = security.decideLoginStep(policy, admin.two_factor_enabled);

  if (step === 'session') {
    return issueFullSession(admin, req, 'password', existingContext);
  }

  const purpose = step === 'challenge' ? 'login' : 'enroll';
  const [ctx, token] = await Promise.all([
    existingContext ? Promise.resolve(existingContext) : security.contextFromRequest(req),
    security.createChallenge(admin.id, purpose),
  ]);
  security.recordAudit({
    ...ctx,
    adminId: admin.id,
    accountLabel: security.maskAccount(admin.email || admin.username),
    roleCode: admin.role_code,
    eventType: 'LOGIN_CHALLENGE_CREATED',
    outcome: 'challenged',
    authMethod: 'password',
    twoFactorMethod: purpose,
  }).catch((e) => console.warn('[StaffAudit] Challenge audit error:', e.message));

  if (purpose === 'enroll') {
    return {
      step: 'enroll',
      enrollmentToken: token,
      methods: ['totp'],
    };
  }

  return {
    step: 'challenge',
    challengeToken: token,
    methods: ['totp', 'recovery', ...(security.allowEmailOtp(policy, admin.role_code) ? ['email'] : [])],
  };
}

async function startEnrollment(enrollmentToken) {
  const { row } = await security.loadChallenge(enrollmentToken, 'staff_2fa_enroll');
  const admin = await db.select(TABLES.ADMINS, 'id, email, username, two_factor_enabled', 'id = ?', [row.admin_id]);
  if (!admin) throw Object.assign(new Error('Account not found'), { status: 401 });
  if (Number(admin.two_factor_enabled) === 1) {
    throw Object.assign(new Error('Authenticator is already enabled'), { status: 400 });
  }
  const { secret, otpauthUrl } = security.generate2FASecret(admin.email || admin.username || 'staff');
  const qrCode = await security.generate2FAQRCode(otpauthUrl);
  await db.update(
    TABLES.ADMIN_AUTH_CHALLENGES,
    { pending_secret_enc: security.encryptSecret(secret) },
    'id = ?',
    [row.id]
  );
  return { qrCode, manualKey: secret };
}

async function confirmEnrollment(enrollmentToken, code, req) {
  const { row } = await security.loadChallenge(enrollmentToken, 'staff_2fa_enroll');
  const admin = await db.query(
    `SELECT a.*, COALESCE(r.role_code, a.role, 'admin') AS role_code, COALESCE(r.role_name, a.role, 'Admin') AS role_name
     FROM ${TABLES.ADMINS} a LEFT JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?`,
    [row.admin_id]
  );
  if (!admin?.pending_secret_enc && !row.pending_secret_enc) {
    throw Object.assign(new Error('Start authenticator setup first'), { status: 400 });
  }
  const pending = row.pending_secret_enc;
  const check = security.verifyTotpDetailed(pending, code, admin.totp_last_step);
  if (!check.ok) {
    const ctx = await security.contextFromRequest(req);
    await security.recordAudit({
      ...ctx,
      adminId: admin.id,
      accountLabel: security.maskAccount(admin.email),
      roleCode: admin.role_code,
      eventType: 'TWO_FACTOR_FAILURE',
      outcome: 'failure',
      failureCategory: check.replay ? 'otp_replay' : 'invalid_otp',
      twoFactorMethod: 'totp',
    });
    throw Object.assign(new Error('Invalid authenticator code'), { status: 401 });
  }
  const codes = security.generateBackupCodes(8);
  await db.update(TABLES.ADMINS, {
    two_factor_enabled: 1,
    two_factor_secret: pending,
    totp_last_step: check.step,
  }, 'id = ?', [admin.id]);
  await db.query(`DELETE FROM ${TABLES.ADMIN_RECOVERY_CODES} WHERE admin_id = ?`, [admin.id]);
  for (const plain of codes) {
    await db.insert(TABLES.ADMIN_RECOVERY_CODES, {
      admin_id: admin.id,
      code_hash: security.hashRecoveryCode(plain),
    });
  }
  await security.consumeChallenge(row.id);
  const ctx = await security.contextFromRequest(req);
  await security.recordAudit({
    ...ctx,
    adminId: admin.id,
    accountLabel: security.maskAccount(admin.email),
    roleCode: admin.role_code,
    eventType: 'TWO_FACTOR_ENROLLED',
    outcome: 'success',
    twoFactorMethod: 'totp',
  });
  const session = await issueFullSession(admin, req, 'totp', ctx);
  return { ...session, recoveryCodes: codes };
}

async function verifySecondFactor(challengeToken, code, method, req) {
  const tStart = Date.now();
  const { row } = await security.loadChallenge(challengeToken, 'staff_2fa_login');
  const [admin, ctx] = await Promise.all([
    db.query(
      `SELECT a.*, COALESCE(r.role_code, a.role, 'admin') AS role_code, COALESCE(r.role_name, a.role, 'Admin') AS role_name
       FROM ${TABLES.ADMINS} a LEFT JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?`,
      [row.admin_id]
    ),
    security.contextFromRequest(req),
  ]);

  if (!admin || Number(admin.two_factor_enabled) !== 1) {
    throw Object.assign(new Error('Authenticator is not enabled'), { status: 400 });
  }

  const fail = async (category) => {
    security.recordAudit({
      ...ctx,
      adminId: admin.id,
      accountLabel: security.maskAccount(admin.email),
      roleCode: admin.role_code,
      eventType: 'TWO_FACTOR_FAILURE',
      outcome: 'failure',
      failureCategory: category,
      twoFactorMethod: method,
    }).catch((e) => console.warn('[StaffAudit] 2FA fail audit error:', e.message));
    throw Object.assign(new Error('Invalid authenticator code'), { status: 401 });
  };

  if (method === 'recovery') {
    const hash = security.hashRecoveryCode(code);
    const match = await db.query(
      `SELECT id FROM ${TABLES.ADMIN_RECOVERY_CODES} WHERE admin_id = ? AND code_hash = ? AND used_at IS NULL LIMIT 1`,
      [admin.id, hash]
    );
    if (!match) return fail('invalid_recovery_code');
    await Promise.all([
      db.update(TABLES.ADMIN_RECOVERY_CODES, { used_at: new Date() }, 'id = ? AND used_at IS NULL', [match.id]),
      security.consumeChallenge(row.id),
    ]);
  } else if (method === 'email') {
    const policy = await security.loadPolicy(admin.role_id, admin.role_code);
    if (!security.allowEmailOtp(policy, admin.role_code)) return fail('email_otp_not_allowed');
    if (!row.email_otp_hash || !row.email_otp_expires_at || new Date(row.email_otp_expires_at) < new Date()) {
      return fail('otp_expired');
    }
    if (security.hashValue(String(code || '').replace(/\s/g, '')) !== row.email_otp_hash) return fail('invalid_otp');
    await security.consumeChallenge(row.id);
  } else {
    const check = security.verifyTotpDetailed(admin.two_factor_secret, code, admin.totp_last_step);
    if (!check.ok) return fail(check.replay ? 'otp_replay' : 'invalid_otp');
    const sealed = security.sealIfPlain(admin.two_factor_secret);
    await Promise.all([
      db.update(TABLES.ADMINS, {
        two_factor_secret: sealed,
        totp_last_step: check.step,
      }, 'id = ?', [admin.id]),
      security.consumeChallenge(row.id),
    ]);
  }

  const session = await issueFullSession(admin, req, method === 'recovery' ? 'recovery' : method === 'email' ? 'email_otp' : 'totp', ctx);
  console.log(`[AUTH_PERF] Step 2 (2FA Verification) completed in ${Date.now() - tStart}ms (adminId: ${admin.id}, method: ${method})`);
  return session;
}

async function sendLoginEmailOtp(challengeToken) {
  const { row } = await security.loadChallenge(challengeToken, 'staff_2fa_login');
  const admin = await db.query(
    `SELECT a.id, a.email, a.role_id, COALESCE(r.role_code, a.role) AS role_code
     FROM ${TABLES.ADMINS} a LEFT JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?`,
    [row.admin_id]
  );
  const policy = await security.loadPolicy(admin.role_id, admin.role_code);
  if (!security.allowEmailOtp(policy, admin.role_code)) {
    throw Object.assign(new Error('Email codes are not available for this role'), { status: 403 });
  }
  const otp = String(Math.floor(100000 + Math.random() * 900000));
  await db.update(TABLES.ADMIN_AUTH_CHALLENGES, {
    email_otp_hash: security.hashValue(otp),
    email_otp_expires_at: new Date(Date.now() + 5 * 60 * 1000),
  }, 'id = ?', [row.id]);
  await sendEmailOTP(admin.email, otp);
  return { sent: true };
}

async function disableOwn2FA(adminId, password, code, req) {
  const admin = await db.query(
    `SELECT a.*, COALESCE(r.role_code, a.role) AS role_code FROM ${TABLES.ADMINS} a
     LEFT JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?`,
    [adminId]
  );
  const policy = await security.loadPolicy(admin.role_id, admin.role_code);
  if (policy.enforcement === 'required' || security.PRIVILEGED_ROLES.has(String(admin.role_code).toLowerCase())) {
    throw Object.assign(new Error('2FA is mandatory for this role'), { status: 403 });
  }
  const bcrypt = require('bcryptjs');
  const valid = admin.password && await bcrypt.compare(password, admin.password);
  const check = security.verifyTotpDetailed(admin.two_factor_secret, code, admin.totp_last_step);
  if (!valid || !check.ok) {
    throw Object.assign(new Error('Password or authenticator code is incorrect'), { status: 401 });
  }
  await db.update(TABLES.ADMINS, {
    two_factor_enabled: 0,
    two_factor_secret: null,
    totp_last_step: null,
  }, 'id = ?', [adminId]);
  await db.query(`DELETE FROM ${TABLES.ADMIN_RECOVERY_CODES} WHERE admin_id = ?`, [adminId]);
  const ctx = await security.contextFromRequest(req);
  await security.recordAudit({
    ...ctx,
    adminId,
    accountLabel: security.maskAccount(admin.email),
    roleCode: admin.role_code,
    eventType: 'TWO_FACTOR_DISABLED',
    outcome: 'success',
    twoFactorMethod: 'totp',
  });
  return { disabled: true };
}

async function resetStaff2FA(actor, targetAdminId, reason, actorCode, req) {
  if (String(actor.role_code || actor.role || '').toLowerCase() !== 'super_admin') {
    throw Object.assign(new Error('Super admin access required'), { status: 403 });
  }
  if (!reason || String(reason).trim().length < 8) {
    throw Object.assign(new Error('A reason of at least 8 characters is required'), { status: 400 });
  }
  const actorRow = await db.select(TABLES.ADMINS, 'id, two_factor_secret, totp_last_step, two_factor_enabled', 'id = ?', [actor.id]);
  if (Number(actorRow?.two_factor_enabled) === 1) {
    const check = security.verifyTotpDetailed(actorRow.two_factor_secret, actorCode, actorRow.totp_last_step);
    if (!check.ok) throw Object.assign(new Error('Invalid authenticator code'), { status: 401 });
    await db.update(TABLES.ADMINS, { totp_last_step: check.step }, 'id = ?', [actor.id]);
  }
  const target = await db.query(
    `SELECT a.id, a.email, COALESCE(r.role_code, a.role) AS role_code FROM ${TABLES.ADMINS} a
     LEFT JOIN tbl_roles r ON a.role_id = r.id WHERE a.id = ?`,
    [targetAdminId]
  );
  if (!target) throw Object.assign(new Error('Staff account not found'), { status: 404 });
  await db.update(TABLES.ADMINS, {
    two_factor_enabled: 0,
    two_factor_secret: null,
    totp_last_step: null,
  }, 'id = ?', [targetAdminId]);
  await db.query(`DELETE FROM ${TABLES.ADMIN_RECOVERY_CODES} WHERE admin_id = ?`, [targetAdminId]);
  const sessions = await db.queryAll(
    `SELECT session_id FROM ${TABLES.ADMIN_SESSIONS} WHERE admin_id = ? AND revoked_at IS NULL`,
    [targetAdminId]
  ).catch(() => []);
  for (const session of sessions || []) {
    await security.revokeSession(targetAdminId, session.session_id, '2fa_reset');
  }
  const ctx = await security.contextFromRequest(req);
  await security.recordAudit({
    ...ctx,
    adminId: targetAdminId,
    accountLabel: security.maskAccount(target.email),
    roleCode: target.role_code,
    eventType: 'TWO_FACTOR_RESET',
    outcome: 'revoked',
    reason: String(reason).trim(),
    adminAction: 'reset_2fa',
  });
  await security.recordAudit({
    ...ctx,
    adminId: actor.id,
    accountLabel: security.maskAccount(target.email),
    roleCode: actor.role_code || actor.role,
    eventType: 'ADMIN_SECURITY_ACTION',
    outcome: 'success',
    reason: String(reason).trim(),
    adminAction: 'reset_2fa',
  });
  return { reset: true };
}

module.exports = {
  GENERIC_LOGIN_ERROR,
  adminPayload,
  completePasswordLogin,
  startEnrollment,
  confirmEnrollment,
  verifySecondFactor,
  sendLoginEmailOtp,
  disableOwn2FA,
  resetStaff2FA,
  issueFullSession,
};
