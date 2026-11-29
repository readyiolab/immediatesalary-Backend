const crypto = require('crypto');
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');

const SHARE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const SHARE_CODE_LEN = 8;

function slugifyName(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function generateShareCode() {
  const bytes = crypto.randomBytes(SHARE_CODE_LEN);
  let out = '';
  for (let i = 0; i < SHARE_CODE_LEN; i += 1) {
    out += SHARE_CODE_ALPHABET[bytes[i] % SHARE_CODE_ALPHABET.length];
  }
  return out;
}

function buildLoginRedirectPath(admin) {
  const id = Number(admin.id);
  const nameSlug = slugifyName(admin.full_name) || `cm-${id}`;
  const params = new URLSearchParams({
    utm_source: 'cm',
    utm_medium: 'share',
    utm_campaign: String(id),
    utm_content: nameSlug,
  });
  return `/login?${params.toString()}`;
}

async function ensureShareCode(adminId) {
  const id = Number(adminId);
  if (!id) {
    const err = new Error('Admin not found');
    err.statusCode = 404;
    throw err;
  }

  const existing = await db.select(
    TABLES.ADMINS,
    'id, full_name, status, share_code',
    'id = ?',
    [id]
  );
  if (!existing) {
    const err = new Error('Admin not found');
    err.statusCode = 404;
    throw err;
  }
  if (String(existing.status || '').toLowerCase() !== 'active') {
    const err = new Error('Admin account is not active');
    err.statusCode = 403;
    throw err;
  }
  if (existing.share_code) {
    return existing;
  }

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = generateShareCode();
    try {
      const updated = await db.update(
        TABLES.ADMINS,
        { share_code: code },
        'id = ? AND (share_code IS NULL OR share_code = ?)',
        [id, '']
      );
      if (updated?.affected_rows) {
        return { ...existing, share_code: code };
      }
      const again = await db.select(
        TABLES.ADMINS,
        'id, full_name, status, share_code',
        'id = ?',
        [id]
      );
      if (again?.share_code) return again;
    } catch (err) {
      if (err?.code === 'ER_DUP_ENTRY') continue;
      throw err;
    }
  }

  const err = new Error('Could not allocate share code');
  err.statusCode = 500;
  throw err;
}

async function getShareLinkForAdmin(adminId) {
  const admin = await ensureShareCode(adminId);
  const redirectPath = buildLoginRedirectPath(admin);
  return {
    code: admin.share_code,
    shortPath: `/s/${admin.share_code}`,
    redirectPath,
    longUrlPath: redirectPath,
  };
}

async function resolveShareCode(code) {
  const trimmed = String(code || '').trim();
  if (!/^[A-Za-z0-9]{6,12}$/.test(trimmed)) {
    const err = new Error('Invalid share link');
    err.statusCode = 404;
    throw err;
  }

  const admin = await db.select(
    TABLES.ADMINS,
    'id, full_name, status, share_code',
    'share_code = ?',
    [trimmed]
  );
  if (!admin || String(admin.status || '').toLowerCase() !== 'active') {
    const err = new Error('Share link not found');
    err.statusCode = 404;
    throw err;
  }

  return {
    adminId: admin.id,
    fullName: admin.full_name,
    code: admin.share_code,
    redirectPath: buildLoginRedirectPath(admin),
  };
}

module.exports = {
  ensureShareCode,
  getShareLinkForAdmin,
  resolveShareCode,
  buildLoginRedirectPath,
};
