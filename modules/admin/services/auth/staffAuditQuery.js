const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');

function pageParams(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 25));
  return { page, limit, offset: (page - 1) * limit };
}

const SORTS = {
  latest: 'e.created_at DESC, e.id DESC',
  oldest: 'e.created_at ASC, e.id ASC',
};

function filters(query) {
  const where = ['1=1'];
  const params = [];
  if (query.from) {
    where.push('e.created_at >= ?');
    params.push(query.from);
  }
  if (query.to) {
    const to = String(query.to);
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      where.push('e.created_at < DATE_ADD(?, INTERVAL 1 DAY)');
    } else {
      where.push('e.created_at <= ?');
    }
    params.push(to);
  }
  if (query.adminId) {
    where.push('e.admin_id = ?');
    params.push(Number(query.adminId));
  }
  if (query.role) {
    where.push('e.role_code = ?');
    params.push(String(query.role));
  }
  if (query.outcome) {
    where.push('e.outcome = ?');
    params.push(String(query.outcome));
  }
  if (query.eventType) {
    where.push('e.event_type = ?');
    params.push(String(query.eventType));
  }
  if (query.method) {
    where.push('(e.auth_method = ? OR e.two_factor_method = ?)');
    params.push(String(query.method), String(query.method));
  }
  if (query.ip) {
    where.push('e.ip_address = ?');
    params.push(String(query.ip));
  }
  if (query.country) {
    where.push('e.country = ?');
    params.push(String(query.country));
  }
  if (query.region) {
    where.push('e.region = ?');
    params.push(String(query.region));
  }
  if (query.city) {
    where.push('e.city = ?');
    params.push(String(query.city));
  }
  if (query.suspicious === '1' || query.suspicious === 'true') {
    where.push("e.event_type IN ('SUSPICIOUS_LOGIN','NEW_DEVICE_DETECTED','ACCOUNT_LOCKED')");
  }
  if (query.device) {
    where.push('(e.browser_name = ? OR e.device_type = ? OR e.os_name = ?)');
    params.push(String(query.device), String(query.device), String(query.device));
  }
  if (query.search) {
    const search = String(query.search).slice(0, 80);
    const like = `%${search}%`;
    const numericAdminId = /^\d+$/.test(search) && String(Number(search)) === search
      ? Number(search)
      : null;
    where.push(numericAdminId === null
      ? '(e.account_label LIKE ? OR e.event_type LIKE ?)'
      : '(e.account_label LIKE ? OR e.event_type LIKE ? OR e.admin_id = ?)');
    params.push(like, like);
    if (numericAdminId !== null) params.push(numericAdminId);
  }
  return { where: where.join(' AND '), params };
}

async function searchEvents(query) {
  const { page, limit, offset } = pageParams(query);
  const { where, params } = filters(query);
  const order = SORTS[query.sort] || SORTS.latest;
  const [rows, totalRow] = await Promise.all([
    db.queryAll(
      `SELECT e.id, e.event_uuid, e.admin_id, e.account_label, e.role_code, e.event_type, e.outcome,
              e.created_at, e.ip_address, e.browser_name, e.os_name, e.device_type, e.country, e.region, e.city,
              e.location_status, e.auth_method, e.two_factor_method, e.failure_category, e.risk_flags, e.reason
       FROM ${TABLES.AUTH_AUDIT_EVENTS} e
       WHERE ${where}
       ORDER BY ${order}
       LIMIT ${limit} OFFSET ${offset}`,
      params
    ),
    db.query(
      `SELECT COUNT(*) AS total FROM ${TABLES.AUTH_AUDIT_EVENTS} e WHERE ${where}`,
      params
    ),
  ]);
  return {
    events: rows || [],
    pagination: { page, limit, total: Number(totalRow?.total || 0), totalPages: Math.ceil(Number(totalRow?.total || 0) / limit) },
  };
}

async function eventDetail(id) {
  return db.query(
    `SELECT id, event_uuid, admin_id, account_label, role_code, event_type, outcome, created_at,
            ip_address, user_agent, browser_name, os_name, device_type, country, region, city,
            location_status, auth_method, two_factor_method, failure_category, session_ref, request_id,
            risk_flags, admin_action, reason
     FROM ${TABLES.AUTH_AUDIT_EVENTS} WHERE id = ?`,
    [id]
  );
}

async function summary() {
  const rows = await db.queryAll(
    `SELECT event_type, outcome, COUNT(*) AS n
     FROM ${TABLES.AUTH_AUDIT_EVENTS}
     WHERE created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)
     GROUP BY event_type, outcome`
  );
  const counts = {
    attempts: 0,
    success: 0,
    failed: 0,
    locked: 0,
    suspicious: 0,
    twoFactorChanges: 0,
  };
  for (const row of rows || []) {
    const n = Number(row.n || 0);
    if (['LOGIN_SUCCESS', 'LOGIN_FAILURE', 'LOGIN_CHALLENGE_CREATED', 'TWO_FACTOR_SUCCESS', 'TWO_FACTOR_FAILURE'].includes(row.event_type)) {
      counts.attempts += n;
    }
    if (row.event_type === 'LOGIN_SUCCESS' || row.event_type === 'TWO_FACTOR_SUCCESS') counts.success += n;
    if (row.outcome === 'failure') counts.failed += n;
    if (row.event_type === 'ACCOUNT_LOCKED') counts.locked += n;
    if (row.event_type === 'SUSPICIOUS_LOGIN' || row.event_type === 'NEW_DEVICE_DETECTED') counts.suspicious += n;
    if (['TWO_FACTOR_ENROLLED', 'TWO_FACTOR_DISABLED', 'TWO_FACTOR_RESET'].includes(row.event_type)) counts.twoFactorChanges += n;
  }
  const missing = await db.query(
    `SELECT COUNT(*) AS n FROM ${TABLES.ADMINS} a
     LEFT JOIN tbl_roles r ON a.role_id = r.id
     LEFT JOIN ${TABLES.ROLE_2FA_POLICIES} p ON p.role_id = r.id
     WHERE a.status = 'active' AND COALESCE(a.two_factor_enabled, 0) = 0 AND p.enforcement = 'required'`
  );
  const sessions = await db.query(
    `SELECT COUNT(*) AS n FROM ${TABLES.ADMIN_SESSIONS} WHERE revoked_at IS NULL AND expires_at > UTC_TIMESTAMP()`
  );
  return {
    ...counts,
    mandatoryNotEnrolled: Number(missing?.n || 0),
    activeSessions: Number(sessions?.n || 0),
  };
}

async function listSessions(adminId) {
  const params = [];
  let where = 's.revoked_at IS NULL';
  if (adminId) {
    where += ' AND s.admin_id = ?';
    params.push(adminId);
  }
  return db.queryAll(
    `SELECT s.session_id, s.admin_id, s.role_code, s.login_at, s.last_activity_at, s.ip_address,
            s.browser_name, s.os_name, s.auth_method, s.two_factor_completed, s.expires_at,
            a.email
     FROM ${TABLES.ADMIN_SESSIONS} s
     LEFT JOIN ${TABLES.ADMINS} a ON a.id = s.admin_id
     WHERE ${where}
     ORDER BY s.login_at DESC
     LIMIT 100`,
    params
  );
}

async function listPolicies() {
  return db.queryAll(
    `SELECT p.id, p.role_id, r.role_code, r.role_name, p.enforcement, p.allow_email_otp, p.grace_until, p.updated_at
     FROM ${TABLES.ROLE_2FA_POLICIES} p
     JOIN tbl_roles r ON r.id = p.role_id
     ORDER BY r.role_name`
  );
}

module.exports = {
  searchEvents,
  eventDetail,
  summary,
  listSessions,
  listPolicies,
};
