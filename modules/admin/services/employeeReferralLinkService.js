const db = require('../../../config/database');
const TABLES = require('../../../config/tables');

const UTM_SOURCE = 'referral';
const UTM_MEDIUM = 'employee';

function slugifyName(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
}

function buildLoginPath(campaignSlug, displayName) {
  const params = new URLSearchParams({
    utm_source: UTM_SOURCE,
    utm_medium: UTM_MEDIUM,
    utm_campaign: String(campaignSlug),
  });
  const content = String(displayName || '').trim().slice(0, 120);
  if (content) params.set('utm_content', content);
  return `/login?${params.toString()}`;
}

function buildShortPath(campaignSlug) {
  const slug = String(campaignSlug || '').trim();
  if (!slug) return '';
  return `/r/${encodeURIComponent(slug)}`;
}

function clipSessionKey(value) {
  return String(value || '')
    .trim()
    .slice(0, 64);
}

function normalizeDateBound(value, endOfDay = false) {
  const raw = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  return endOfDay ? `${raw} 23:59:59` : `${raw} 00:00:00`;
}

async function allocateUniqueSlug(baseSlug) {
  const base = baseSlug || 'referrer';
  let candidate = base;
  for (let n = 1; n < 500; n += 1) {
    const existing = await db.select(
      TABLES.EMPLOYEE_REFERRAL_LINKS,
      'id',
      'campaign_slug = ?',
      [candidate]
    );
    if (!existing) return candidate;
    candidate = `${base}-${n + 1}`.slice(0, 80);
  }
  const err = new Error('Could not allocate a unique campaign slug');
  err.statusCode = 409;
  throw err;
}

function assertAllowedRole(admin) {
  const role = String(admin?.role_code || admin?.role || '')
    .trim()
    .toLowerCase();
  if (!['super_admin', 'org_admin', 'operations_manager'].includes(role)) {
    const err = new Error('Not allowed to manage employee referral links');
    err.statusCode = 403;
    throw err;
  }
}

async function createReferralLink({ name, adminId }) {
  const displayName = String(name || '').trim().slice(0, 120);
  if (!displayName) {
    const err = new Error('Name is required');
    err.statusCode = 400;
    throw err;
  }

  const baseSlug = slugifyName(displayName);
  if (!baseSlug) {
    const err = new Error('Name must include letters or numbers');
    err.statusCode = 400;
    throw err;
  }

  const campaignSlug = await allocateUniqueSlug(baseSlug);
  const inserted = await db.insert(TABLES.EMPLOYEE_REFERRAL_LINKS, {
    display_name: displayName,
    campaign_slug: campaignSlug,
    created_by_admin_id: adminId || null,
    status: 'active',
  });

  const row = await db.select(
    TABLES.EMPLOYEE_REFERRAL_LINKS,
    '*',
    'id = ?',
    [inserted.insertId]
  );
  return formatLink(row);
}

/**
 * Record a unique session click for a campaign slug.
 * @param {{ slug: string, sessionKey: string, requireActive?: boolean }} opts
 */
async function recordReferralClick({ slug, sessionKey, requireActive = false }) {
  const campaignSlug = String(slug || '')
    .trim()
    .toLowerCase()
    .slice(0, 80);
  const session = clipSessionKey(sessionKey);
  if (!campaignSlug) {
    const err = new Error('Referral slug is required');
    err.statusCode = 400;
    throw err;
  }
  if (!session) {
    const err = new Error('sessionKey is required');
    err.statusCode = 400;
    throw err;
  }

  const where = requireActive
    ? 'campaign_slug = ? AND status = ?'
    : 'campaign_slug = ?';
  const params = requireActive ? [campaignSlug, 'active'] : [campaignSlug];
  const link = await db.select(
    TABLES.EMPLOYEE_REFERRAL_LINKS,
    'id, display_name, campaign_slug, status',
    where,
    params
  );
  if (!link) {
    const err = new Error('Referral link not found');
    err.statusCode = 404;
    throw err;
  }

  let recorded = false;
  try {
    await db.insert(TABLES.EMPLOYEE_REFERRAL_CLICKS, {
      referral_link_id: link.id,
      campaign_slug: link.campaign_slug,
      session_key: session,
    });
    recorded = true;
  } catch (err) {
    // Duplicate session for this campaign — not an error
    const code = String(err?.code || '');
    if (code !== 'ER_DUP_ENTRY') throw err;
  }

  return {
    recorded,
    linkId: link.id,
    campaignSlug: link.campaign_slug,
    displayName: link.display_name,
    redirectPath: buildLoginPath(link.campaign_slug, link.display_name),
  };
}

/** Resolve short link: record click (active only) + return login redirect. */
async function resolveReferralSlug(slug, sessionKey) {
  return recordReferralClick({ slug, sessionKey, requireActive: true });
}

/** Back-compat click from long /login?utm_* URL (known slug, any status). */
async function recordPublicReferralClick(slug, sessionKey) {
  return recordReferralClick({ slug, sessionKey, requireActive: false });
}

async function listReferralLinks({ from = null, to = null } = {}) {
  const fromTs = normalizeDateBound(from, false);
  const toTs = normalizeDateBound(to, true);

  const clickDateSql = [];
  const loginDateSql = [];
  const draftDateSql = [];
  const submittedDateSql = [];

  if (fromTs) {
    clickDateSql.push('c.created_at >= ?');
    loginDateSql.push('COALESCE(u.utm_captured_at, u.created_at) >= ?');
    draftDateSql.push('la.created_at >= ?');
    submittedDateSql.push('la.submitted_at >= ?');
  }
  if (toTs) {
    clickDateSql.push('c.created_at <= ?');
    loginDateSql.push('COALESCE(u.utm_captured_at, u.created_at) <= ?');
    draftDateSql.push('la.created_at <= ?');
    submittedDateSql.push('la.submitted_at <= ?');
  }

  const clickWhere = clickDateSql.length ? `AND ${clickDateSql.join(' AND ')}` : '';
  const loginWhere = loginDateSql.length ? `AND ${loginDateSql.join(' AND ')}` : '';
  const draftWhere = draftDateSql.length ? `AND ${draftDateSql.join(' AND ')}` : '';
  const submittedWhere = submittedDateSql.length ? `AND ${submittedDateSql.join(' AND ')}` : '';

  // Placeholder order: clicks dates → logins utm+dates → drafts utm+dates → submitted utm+dates → apps utm
  const sqlParams = [];
  if (fromTs) sqlParams.push(fromTs);
  if (toTs) sqlParams.push(toTs);
  sqlParams.push(UTM_SOURCE, UTM_MEDIUM);
  if (fromTs) sqlParams.push(fromTs);
  if (toTs) sqlParams.push(toTs);
  sqlParams.push(UTM_SOURCE, UTM_MEDIUM);
  if (fromTs) sqlParams.push(fromTs);
  if (toTs) sqlParams.push(toTs);
  sqlParams.push(UTM_SOURCE, UTM_MEDIUM);
  if (fromTs) sqlParams.push(fromTs);
  if (toTs) sqlParams.push(toTs);
  sqlParams.push(UTM_SOURCE, UTM_MEDIUM);

  const rows = await db.queryAll(
    `
    SELECT
      erl.id,
      erl.display_name,
      erl.campaign_slug,
      erl.status,
      erl.created_by_admin_id,
      erl.created_at,
      adm.full_name AS created_by_name,
      (
        SELECT COUNT(*)
        FROM ${TABLES.EMPLOYEE_REFERRAL_CLICKS} c
        WHERE c.referral_link_id = erl.id
          ${clickWhere}
      ) AS click_count,
      (
        SELECT COUNT(*)
        FROM ${TABLES.USERS} u
        WHERE u.utm_source = ?
          AND u.utm_medium = ?
          AND u.utm_campaign = erl.campaign_slug
          ${loginWhere}
      ) AS signup_count,
      (
        SELECT COUNT(*)
        FROM ${TABLES.LOAN_APPLICATIONS} la
        INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
        WHERE u.utm_source = ?
          AND u.utm_medium = ?
          AND u.utm_campaign = erl.campaign_slug
          AND la.application_status = 'draft'
          ${draftWhere}
      ) AS draft_count,
      (
        SELECT COUNT(*)
        FROM ${TABLES.LOAN_APPLICATIONS} la
        INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
        WHERE u.utm_source = ?
          AND u.utm_medium = ?
          AND u.utm_campaign = erl.campaign_slug
          AND la.submitted_at IS NOT NULL
          ${submittedWhere}
      ) AS submitted_count,
      (
        SELECT COUNT(*)
        FROM ${TABLES.LOAN_APPLICATIONS} la
        INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
        WHERE u.utm_source = ?
          AND u.utm_medium = ?
          AND u.utm_campaign = erl.campaign_slug
      ) AS application_count
    FROM ${TABLES.EMPLOYEE_REFERRAL_LINKS} erl
    LEFT JOIN ${TABLES.ADMINS} adm ON adm.id = erl.created_by_admin_id
    ORDER BY erl.created_at DESC, erl.id DESC
    `,
    sqlParams
  );

  return (rows || []).map(formatLink);
}

async function listReferralApplications(linkId, { status = 'all', from = null, to = null, limit = 50 } = {}) {
  const id = Number(linkId);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new Error('Invalid referral link id');
    err.statusCode = 400;
    throw err;
  }
  const link = await db.select(TABLES.EMPLOYEE_REFERRAL_LINKS, '*', 'id = ?', [id]);
  if (!link) {
    const err = new Error('Referral link not found');
    err.statusCode = 404;
    throw err;
  }

  const fromTs = normalizeDateBound(from, false);
  const toTs = normalizeDateBound(to, true);
  const statusKey = String(status || 'all').toLowerCase();
  const where = [
    'u.utm_source = ?',
    'u.utm_medium = ?',
    'u.utm_campaign = ?',
  ];
  const params = [UTM_SOURCE, UTM_MEDIUM, link.campaign_slug];

  if (statusKey === 'draft') {
    where.push(`la.application_status = 'draft'`);
    if (fromTs) {
      where.push('la.created_at >= ?');
      params.push(fromTs);
    }
    if (toTs) {
      where.push('la.created_at <= ?');
      params.push(toTs);
    }
  } else if (statusKey === 'submitted') {
    where.push('la.submitted_at IS NOT NULL');
    if (fromTs) {
      where.push('la.submitted_at >= ?');
      params.push(fromTs);
    }
    if (toTs) {
      where.push('la.submitted_at <= ?');
      params.push(toTs);
    }
  } else {
    if (fromTs) {
      where.push('la.created_at >= ?');
      params.push(fromTs);
    }
    if (toTs) {
      where.push('la.created_at <= ?');
      params.push(toTs);
    }
  }

  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  params.push(lim);

  const rows = await db.queryAll(
    `
    SELECT
      la.id,
      la.lead_id,
      la.loan_account_number,
      la.application_status,
      la.created_at,
      la.submitted_at,
      up.full_name,
      u.mobile,
      u.email,
      u.customer_code
    FROM ${TABLES.LOAN_APPLICATIONS} la
    INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
    LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
    WHERE ${where.join(' AND ')}
    ORDER BY COALESCE(la.submitted_at, la.created_at) DESC, la.id DESC
    LIMIT ?
    `,
    params
  );

  return {
    link: formatLink({ ...link, signup_count: 0, application_count: 0, click_count: 0, draft_count: 0, submitted_count: 0 }),
    applications: (rows || []).map((r) => ({
      id: r.id,
      leadId: r.lead_id,
      loanAccountNumber: r.loan_account_number,
      status: r.application_status,
      createdAt: r.created_at,
      submittedAt: r.submitted_at,
      fullName: r.full_name || null,
      mobile: r.mobile || null,
      email: r.email || null,
      customerCode: r.customer_code || null,
    })),
  };
}

async function updateReferralLinkStatus(id, status) {
  const linkId = Number(id);
  if (!Number.isInteger(linkId) || linkId <= 0) {
    const err = new Error('Invalid referral link id');
    err.statusCode = 400;
    throw err;
  }
  const next = String(status || '').toLowerCase() === 'inactive' ? 'inactive' : 'active';
  const existing = await db.select(TABLES.EMPLOYEE_REFERRAL_LINKS, '*', 'id = ?', [linkId]);
  if (!existing) {
    const err = new Error('Referral link not found');
    err.statusCode = 404;
    throw err;
  }
  await db.update(TABLES.EMPLOYEE_REFERRAL_LINKS, { status: next }, 'id = ?', [linkId]);
  const row = await db.select(TABLES.EMPLOYEE_REFERRAL_LINKS, '*', 'id = ?', [linkId]);
  return formatLink(row);
}

function formatLink(row) {
  if (!row) return null;
  return {
    id: row.id,
    displayName: row.display_name,
    campaignSlug: row.campaign_slug,
    status: row.status,
    createdByAdminId: row.created_by_admin_id ?? null,
    createdByName: row.created_by_name || null,
    createdAt: row.created_at,
    clickCount: Number(row.click_count) || 0,
    signupCount: Number(row.signup_count) || 0,
    loginCount: Number(row.signup_count) || 0,
    draftCount: Number(row.draft_count) || 0,
    submittedCount: Number(row.submitted_count) || 0,
    applicationCount: Number(row.application_count) || 0,
    loginPath: buildLoginPath(row.campaign_slug, row.display_name),
    shortPath: buildShortPath(row.campaign_slug),
    utm: {
      source: UTM_SOURCE,
      medium: UTM_MEDIUM,
      campaign: row.campaign_slug,
      content: row.display_name,
    },
  };
}

module.exports = {
  UTM_SOURCE,
  UTM_MEDIUM,
  assertAllowedRole,
  createReferralLink,
  listReferralLinks,
  listReferralApplications,
  updateReferralLinkStatus,
  resolveReferralSlug,
  recordPublicReferralClick,
  buildLoginPath,
  buildShortPath,
  slugifyName,
};
