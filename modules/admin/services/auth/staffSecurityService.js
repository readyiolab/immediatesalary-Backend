const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const redis = require('../../../../utils/infra/redis');
const { jwtSecret } = require('../../../../config/dotenvConfig');
const {
  generate2FASecret,
  generate2FAQRCode,
  generateBackupCodes,
  verifyTotpDetailed,
  decodeToken,
} = require('../../../../utils/auth/jwtHelper');
const {
  encryptSecret,
  decryptSecret,
  sealIfPlain,
  hashValue,
  hashRecoveryCode,
} = require('../../../../utils/auth/totpCrypto');
const sessionService = require('../../../../utils/auth/sessionService');
const { getClientIpAddress } = require('../../../../utils/common/helpers');
const {
  REQUIRED_ROLE_CODES,
  PRIVILEGED_ROLES,
  maskAccount,
  decideLoginStep,
  assertPolicyChange,
} = require('../../../../utils/auth/staffSecurityPolicy');

const CHALLENGE_TTL_SEC = 5 * 60;
const LOCK_TTL_SEC = 15 * 60;
const FAIL_LOCK_THRESHOLD = 8;

function parseUserAgent(ua) {
  const agent = String(ua || '');
  let browser = 'Unknown';
  if (/Edg\//.test(agent)) browser = 'Edge';
  else if (/Chrome\//.test(agent)) browser = 'Chrome';
  else if (/Firefox\//.test(agent)) browser = 'Firefox';
  else if (/Safari\//.test(agent)) browser = 'Safari';
  let os = 'Unknown';
  if (/Windows/.test(agent)) os = 'Windows';
  else if (/Android/.test(agent)) os = 'Android';
  else if (/iPhone|iPad/.test(agent)) os = 'iOS';
  else if (/Mac OS/.test(agent)) os = 'macOS';
  else if (/Linux/.test(agent)) os = 'Linux';
  const device = /Mobile|Android|iPhone/.test(agent) ? 'mobile' : 'desktop';
  return { browser, os, device };
}

function missingTable(err) {
  return err && (err.code === 'ER_NO_SUCH_TABLE' || /doesn't exist/i.test(String(err.message || '')));
}

function signScope(payload) {
  return jwt.sign(payload, jwtSecret, { expiresIn: CHALLENGE_TTL_SEC });
}

function readScope(token, purpose) {
  const decoded = jwt.verify(token, jwtSecret);
  if (!decoded || decoded.purpose !== purpose || !decoded.challenge) {
    const err = new Error('This security step has expired. Sign in again.');
    err.status = 401;
    throw err;
  }
  return decoded;
}

async function lookupGeo(ip) {
  const template = process.env.IP_GEO_LOOKUP_URL;
  if (!template || !ip || ip === 'Unknown' || ip.startsWith('127.') || ip === '::1') {
    return { location_status: 'unavailable', country: null, region: null, city: null };
  }
  try {
    const url = template.replace('{ip}', encodeURIComponent(ip));
    const response = await fetch(url, { signal: AbortSignal.timeout(800) });
    if (!response.ok) throw new Error('geo lookup failed');
    const body = await response.json();
    const country = body.country || body.country_name || body.countryCode || null;
    const region = body.region || body.regionName || body.state || null;
    const city = body.city || null;
    if (!country && !region && !city) {
      return { location_status: 'unavailable', country: null, region: null, city: null };
    }
    return { location_status: 'approximate', country, region, city };
  } catch {
    return { location_status: 'unavailable', country: null, region: null, city: null };
  }
}

async function loadPolicy(roleId, roleCode) {
  const code = String(roleCode || '').toLowerCase();
  try {
    const row = roleId
      ? await db.query(
        `SELECT enforcement, allow_email_otp, grace_until FROM ${TABLES.ROLE_2FA_POLICIES} WHERE role_id = ? LIMIT 1`,
        [roleId]
      )
      : null;
    if (row) {
      return {
        enforcement: row.enforcement,
        allow_email_otp: PRIVILEGED_ROLES.has(code) ? 0 : Number(row.allow_email_otp) === 1,
        grace_until: row.grace_until,
      };
    }
  } catch (err) {
    if (!missingTable(err)) throw err;
  }
  return {
    enforcement: REQUIRED_ROLE_CODES.has(code) ? 'required' : 'optional',
    allow_email_otp: !REQUIRED_ROLE_CODES.has(code) && !PRIVILEGED_ROLES.has(code),
    grace_until: REQUIRED_ROLE_CODES.has(code) ? new Date(Date.now() + 14 * 24 * 60 * 60 * 1000) : null,
  };
}

async function recordAudit(event) {
  const safe = { ...event };
  delete safe.password;
  delete safe.otp;
  delete safe.token;
  delete safe.secret;
  delete safe.recoveryCode;
  const eventUuid = crypto.randomUUID();
  let prevHash = null;
  try {
    const prev = await db.query(
      `SELECT event_hash FROM ${TABLES.AUTH_AUDIT_EVENTS} ORDER BY id DESC LIMIT 1`
    );
    prevHash = prev?.event_hash || null;
  } catch (err) {
    if (missingTable(err)) return null;
    throw err;
  }
  const body = {
    event_uuid: eventUuid,
    admin_id: safe.adminId || null,
    account_label: safe.accountLabel || null,
    role_code: safe.roleCode || null,
    event_type: safe.eventType,
    outcome: safe.outcome,
    ip_address: safe.ip || null,
    user_agent: safe.userAgent ? String(safe.userAgent).slice(0, 512) : null,
    browser_name: safe.browser || null,
    os_name: safe.os || null,
    device_type: safe.device || null,
    country: safe.country || null,
    region: safe.region || null,
    city: safe.city || null,
    location_status: safe.locationStatus || 'unavailable',
    auth_method: safe.authMethod || null,
    two_factor_method: safe.twoFactorMethod || null,
    failure_category: safe.failureCategory || null,
    session_ref: safe.sessionRef || null,
    request_id: safe.requestId || null,
    risk_flags: safe.riskFlags ? JSON.stringify(safe.riskFlags) : null,
    admin_action: safe.adminAction || null,
    reason: safe.reason ? String(safe.reason).slice(0, 500) : null,
    prev_hash: prevHash,
  };
  body.event_hash = hashValue(JSON.stringify({ ...body, prev_hash: prevHash }));
  await db.insert(TABLES.AUTH_AUDIT_EVENTS, body);
  return eventUuid;
}

async function contextFromRequest(req, extra = {}) {
  const ip = getClientIpAddress(req);
  const ua = req?.headers?.['user-agent'] || '';
  const parsed = parseUserAgent(ua);
  const geo = await lookupGeo(ip);
  return {
    ip,
    userAgent: ua,
    browser: parsed.browser,
    os: parsed.os,
    device: parsed.device,
    country: geo.country,
    region: geo.region,
    city: geo.city,
    locationStatus: geo.location_status,
    requestId: req?.headers?.['x-request-id'] || crypto.randomUUID(),
    ...extra,
  };
}

async function failCount(identifier) {
  const key = `auth:staff_fail:${hashValue(String(identifier || '').toLowerCase())}`;
  try {
    const current = Number(await redis.get(key) || 0);
    return { key, current };
  } catch {
    return { key, current: 0 };
  }
}

async function noteFailure(identifier) {
  const { key, current } = await failCount(identifier);
  const next = current + 1;
  try {
    await redis.set(key, String(next), { ex: LOCK_TTL_SEC });
  } catch {
    /* lockout counter is best-effort */
  }
  if (next >= 3 && current > 0) {
    const delay = Math.min(next * 200, 2000);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  return next;
}

async function clearFailures(identifier) {
  const { key } = await failCount(identifier);
  await redis.del(key);
}

async function assertNotLocked(identifier) {
  const { current } = await failCount(identifier);
  if (current >= FAIL_LOCK_THRESHOLD) {
    const err = new Error('Incorrect email or password. Please try again.');
    err.status = 401;
    err.locked = true;
    throw err;
  }
}

async function createChallenge(adminId, purpose, extra = {}) {
  const raw = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + CHALLENGE_TTL_SEC * 1000);
  await db.insert(TABLES.ADMIN_AUTH_CHALLENGES, {
    admin_id: adminId,
    token_hash: hashValue(raw),
    purpose,
    pending_secret_enc: extra.pendingSecret || null,
    expires_at: expires,
  });
  const token = signScope({
    purpose: purpose === 'enroll' ? 'staff_2fa_enroll' : 'staff_2fa_login',
    adminId,
    challenge: raw,
  });
  return token;
}

async function loadChallenge(token, purpose) {
  const decoded = readScope(token, purpose);
  const row = await db.query(
    `SELECT * FROM ${TABLES.ADMIN_AUTH_CHALLENGES}
     WHERE token_hash = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP()
     LIMIT 1`,
    [hashValue(decoded.challenge), purpose === 'staff_2fa_enroll' ? 'enroll' : 'login']
  );
  if (!row) {
    const err = new Error('This security step has expired. Sign in again.');
    err.status = 401;
    throw err;
  }
  return { decoded, row };
}

async function consumeChallenge(id) {
  await db.update(TABLES.ADMIN_AUTH_CHALLENGES, { consumed_at: new Date() }, 'id = ? AND consumed_at IS NULL', [id]);
}

async function riskForAdmin(adminId, ip, device) {
  const flags = [];
  try {
    const [prior, fails] = await Promise.all([
      db.query(
        `SELECT ip_address, device_type, country FROM ${TABLES.AUTH_AUDIT_EVENTS}
         WHERE admin_id = ? AND event_type = 'LOGIN_SUCCESS'
         ORDER BY id DESC LIMIT 1`,
        [adminId]
      ),
      db.query(
        `SELECT COUNT(*) AS n FROM ${TABLES.AUTH_AUDIT_EVENTS}
         WHERE admin_id = ? AND event_type = 'LOGIN_FAILURE' AND created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR)`,
        [adminId]
      ),
    ]);
    if (!prior) flags.push('new_device');
    else {
      if (prior.ip_address && prior.ip_address !== ip) flags.push('new_ip');
      if (prior.device_type && device && prior.device_type !== device) flags.push('new_device');
      if (prior.country && flags.includes('new_ip')) flags.push('location_change');
    }
    if (Number(fails?.n || 0) >= 3) flags.push('repeated_failures');
  } catch (err) {
    if (!missingTable(err)) throw err;
  }
  return flags;
}

async function recordSession(admin, accessToken, ctx, method) {
  const decoded = decodeToken(accessToken);
  if (!decoded?.sessionId) return null;
  const sessionRef = hashValue(decoded.sessionId);
  try {
    await db.insert(TABLES.ADMIN_SESSIONS, {
      session_id: decoded.sessionId,
      admin_id: admin.id,
      role_code: admin.role_code || admin.role || null,
      login_at: new Date(),
      last_activity_at: new Date(),
      ip_address: ctx.ip || null,
      user_agent: ctx.userAgent ? String(ctx.userAgent).slice(0, 512) : null,
      browser_name: ctx.browser || null,
      os_name: ctx.os || null,
      auth_method: method,
      two_factor_completed: method === 'totp' || method === 'recovery' || method === 'email_otp' ? 1 : 0,
      expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
  } catch (err) {
    if (!missingTable(err)) console.warn('[StaffSecurity] session row:', err.message);
  }
  return { sessionId: decoded.sessionId, sessionRef };
}

async function revokeSession(adminId, sessionId, reason) {
  await sessionService.markSessionRevoked(true, sessionId);
  sessionService.invalidateSessionL1(adminId, true);
  const active = await sessionService.getActiveSession(adminId, true);
  if (!active || active.sessionId === sessionId) {
    await sessionService.clearActiveSession(adminId, true);
  }
  await db.update(
    TABLES.REFRESH_TOKENS,
    { is_revoked: 1 },
    'admin_id = ? AND (is_revoked = 0 OR is_revoked IS NULL)',
    [adminId]
  );
  try {
    await db.update(
      TABLES.ADMIN_SESSIONS,
      { revoked_at: new Date(), revoke_reason: String(reason || 'revoked').slice(0, 255) },
      'session_id = ? AND admin_id = ? AND revoked_at IS NULL',
      [sessionId, adminId]
    );
  } catch (err) {
    if (!missingTable(err)) throw err;
  }
}

async function revokeAllAdminSessions(adminId, reason) {
  let sessions = [];
  try {
    sessions = await db.queryAll(
      `SELECT session_id FROM ${TABLES.ADMIN_SESSIONS}
       WHERE admin_id = ? AND revoked_at IS NULL`,
      [adminId]
    );
  } catch (err) {
    if (!missingTable(err)) throw err;
  }
  await Promise.all((sessions || []).map((session) =>
    sessionService.markSessionRevoked(true, session.session_id)
  ));
  sessionService.invalidateSessionL1(adminId, true);
  await sessionService.clearActiveSession(adminId, true);
  await db.update(
    TABLES.REFRESH_TOKENS,
    { is_revoked: 1 },
    'admin_id = ? AND (is_revoked = 0 OR is_revoked IS NULL)',
    [adminId]
  );
  try {
    await db.update(
      TABLES.ADMIN_SESSIONS,
      { revoked_at: new Date(), revoke_reason: String(reason || 'revoked').slice(0, 255) },
      'admin_id = ? AND revoked_at IS NULL',
      [adminId]
    );
  } catch (err) {
    if (!missingTable(err)) throw err;
  }
}

function allowEmailOtp(policy, roleCode) {
  if (PRIVILEGED_ROLES.has(String(roleCode || '').toLowerCase())) return false;
  return Boolean(policy?.allow_email_otp);
}

module.exports = {
  REQUIRED_ROLE_CODES,
  PRIVILEGED_ROLES,
  maskAccount,
  parseUserAgent,
  decideLoginStep,
  assertPolicyChange,
  hashRecoveryCode,
  loadPolicy,
  recordAudit,
  contextFromRequest,
  noteFailure,
  clearFailures,
  assertNotLocked,
  createChallenge,
  loadChallenge,
  consumeChallenge,
  riskForAdmin,
  recordSession,
  revokeSession,
  revokeAllAdminSessions,
  allowEmailOtp,
  encryptSecret,
  decryptSecret,
  sealIfPlain,
  verifyTotpDetailed,
  generate2FASecret,
  generate2FAQRCode,
  generateBackupCodes,
  hashValue,
};
