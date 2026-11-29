/**
 * Global uniqueness for email + mobile across customers and staff.
 * DB unique indexes cover within-table; this covers cross-table collisions.
 */
const db = require('../../config/database');
const TABLES = require('../../config/tables');
const { APPLICATION_STATUS } = require('../../config/constants');
const { normalizeIndianMobile } = require('../common/helpers');

function normalizeEmail(email) {
  if (email == null || typeof email !== 'string') return null;
  const trimmed = email.trim().toLowerCase();
  return trimmed.length ? trimmed : null;
}

function normalizeMobile(mobile) {
  if (mobile == null || mobile === '') return null;
  const n = normalizeIndianMobile(String(mobile));
  return n && n.length === 10 ? n : null;
}

/**
 * Find another account that already owns this email (login, personal profile, or admin).
 * @returns {{ entity: 'user'|'admin', id: number, source: string }|null}
 */
async function findEmailOwner(email, opts = {}) {
  const { excludeUserId = null, excludeAdminId = null } =
    opts && typeof opts === 'object' ? opts : { excludeUserId: opts || null };
  const normalized = normalizeEmail(email);
  if (!normalized) return null;

  const userRow = await db.query(
    `SELECT id FROM ${TABLES.USERS}
     WHERE email_normalized = ?
       ${excludeUserId ? 'AND id != ?' : ''}
     LIMIT 1`,
    excludeUserId ? [normalized, excludeUserId] : [normalized]
  );
  if (userRow?.id) {
    return { entity: 'user', id: userRow.id, source: 'users', userId: userRow.id };
  }

  const profileRow = await db.query(
    `SELECT user_id FROM ${TABLES.USER_PROFILES}
     WHERE personal_email_normalized = ?
       ${excludeUserId ? 'AND user_id != ?' : ''}
     LIMIT 1`,
    excludeUserId ? [normalized, excludeUserId] : [normalized]
  );
  if (profileRow?.user_id) {
    return {
      entity: 'user',
      id: profileRow.user_id,
      source: 'profile',
      userId: profileRow.user_id,
    };
  }

  const adminRow = await db.query(
    `SELECT id FROM ${TABLES.ADMINS}
     WHERE LOWER(TRIM(email)) = ?
       ${excludeAdminId ? 'AND id != ?' : ''}
     LIMIT 1`,
    excludeAdminId ? [normalized, excludeAdminId] : [normalized]
  );
  if (adminRow?.id) {
    return { entity: 'admin', id: adminRow.id, source: 'admins' };
  }

  return null;
}

/**
 * Find another account that already owns this mobile (user login, profile, or admin).
 */
async function findMobileOwner(mobile, opts = {}) {
  const { excludeUserId = null, excludeAdminId = null } =
    opts && typeof opts === 'object' ? opts : { excludeUserId: opts || null };
  const normalized = normalizeMobile(mobile);
  if (!normalized) return null;

  const mobileVariants = [
    normalized,
    `+91${normalized}`,
    `91${normalized}`,
    `+91 ${normalized}`
  ];

  // 1. Fast indexed lookup on tbl_users
  let userRow = await db.query(
    `SELECT id FROM ${TABLES.USERS}
     WHERE mobile IN (?, ?, ?, ?)
       ${excludeUserId ? 'AND id != ?' : ''}
     LIMIT 1`,
    excludeUserId ? [...mobileVariants, excludeUserId] : mobileVariants
  );
  if (!userRow?.id) {
    userRow = await db.query(
      `SELECT id FROM ${TABLES.USERS}
       WHERE RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(mobile, ''), '+', ''), '-', ''), ' ', ''), 10) = ?
         ${excludeUserId ? 'AND id != ?' : ''}
       LIMIT 1`,
      excludeUserId ? [normalized, excludeUserId] : [normalized]
    );
  }
  if (userRow?.id) {
    return { entity: 'user', id: userRow.id, source: 'users', userId: userRow.id };
  }

  // 2. Fast indexed lookup on tbl_user_profiles
  let profileRow = await db.query(
    `SELECT user_id FROM ${TABLES.USER_PROFILES}
     WHERE mobile IN (?, ?, ?, ?)
       ${excludeUserId ? 'AND user_id != ?' : ''}
     LIMIT 1`,
    excludeUserId ? [...mobileVariants, excludeUserId] : mobileVariants
  );
  if (!profileRow?.user_id) {
    profileRow = await db.query(
      `SELECT user_id FROM ${TABLES.USER_PROFILES}
       WHERE RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(mobile, ''), '+', ''), '-', ''), ' ', ''), 10) = ?
         ${excludeUserId ? 'AND user_id != ?' : ''}
       LIMIT 1`,
      excludeUserId ? [normalized, excludeUserId] : [normalized]
    );
  }
  if (profileRow?.user_id) {
    return {
      entity: 'user',
      id: profileRow.user_id,
      source: 'profile',
      userId: profileRow.user_id,
    };
  }

  // 3. Fast indexed lookup on tbl_admins
  let adminRow = await db.query(
    `SELECT id FROM ${TABLES.ADMINS}
     WHERE mobile IN (?, ?, ?, ?)
       ${excludeAdminId ? 'AND id != ?' : ''}
     LIMIT 1`,
    excludeAdminId ? [...mobileVariants, excludeAdminId] : mobileVariants
  );
  if (!adminRow?.id) {
    adminRow = await db.query(
      `SELECT id FROM ${TABLES.ADMINS}
       WHERE RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(mobile, ''), '+', ''), '-', ''), ' ', ''), 10) = ?
         ${excludeAdminId ? 'AND id != ?' : ''}
       LIMIT 1`,
      excludeAdminId ? [normalized, excludeAdminId] : [normalized]
    );
  }
  if (adminRow?.id) {
    return { entity: 'admin', id: adminRow.id, source: 'admins' };
  }

  return null;
}

/**
 * Email stuck on a split account from SMS-outage email login (no verified mobile,
 * no real loan apps). Safe for a mobile-verified customer to reclaim after email OTP.
 */
async function isSafeOrphanEmailShell(ownerUserId) {
  const owner = await db.select(
    TABLES.USERS,
    'id, is_mobile_verified, is_email_verified, mobile, email, status',
    'id = ?',
    [ownerUserId]
  );
  if (!owner) return true;
  // Real customer with verified mobile — never take their email
  if (Number(owner.is_mobile_verified) === 1) return false;

  const nonDraft = await db.query(
    `SELECT id FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE user_id = ?
       AND application_status IS NOT NULL
       AND application_status <> ?
     LIMIT 1`,
    [ownerUserId, APPLICATION_STATUS.DRAFT]
  );
  if (nonDraft?.id) return false;
  return true;
}

async function findConflictingEmailOwnerIds(email, excludeUserId) {
  const normalized = normalizeEmail(email);
  if (!normalized) return [];
  const rows = await db.queryAll(
    `SELECT DISTINCT u.id
     FROM ${TABLES.USERS} u
     WHERE u.id != ?
       AND (
         u.email_normalized = ?
         OR u.id IN (
           SELECT up.user_id FROM ${TABLES.USER_PROFILES} up
           WHERE up.personal_email_normalized = ?
         )
       )`,
    [excludeUserId, normalized, normalized]
  );
  return (rows || []).map((r) => Number(r.id)).filter((id) => Number.isFinite(id) && id > 0);
}

async function releaseEmailClaimsFromOthers(userId, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return;

  await Promise.all([
    db.queryAll(
      `UPDATE ${TABLES.USERS}
       SET email = NULL, is_email_verified = 0
       WHERE id != ?
         AND email_normalized = ?
         AND is_mobile_verified = 0`,
      [userId, normalized]
    ),
    db.queryAll(
      `UPDATE ${TABLES.USER_PROFILES}
       SET personal_email = NULL, personal_email_verified = 0
       WHERE user_id != ?
         AND personal_email_normalized = ?
         AND user_id NOT IN (
           SELECT id FROM ${TABLES.USERS} WHERE is_mobile_verified = 1
         )`,
      [userId, normalized]
    ),
  ]);
}

/**
 * Mobile-verified customer reclaims an email stuck on an orphan split account.
 * @returns {Promise<boolean>} true if released / free; false if a real conflict remains
 */
async function tryReleaseOrphanEmailClaims(userId, email) {
  const current = await db.select(
    TABLES.USERS,
    'id, is_mobile_verified',
    'id = ?',
    [userId]
  );
  if (Number(current?.is_mobile_verified) !== 1) return false;

  const ownerIds = await findConflictingEmailOwnerIds(email, userId);
  if (!ownerIds.length) return true;

  for (const ownerId of ownerIds) {
    // eslint-disable-next-line no-await-in-loop
    if (!(await isSafeOrphanEmailShell(ownerId))) return false;
  }

  console.warn(
    `[EmailOwnership] Releasing orphan email claims for mobile-verified user ${userId}`,
    JSON.stringify({ email: normalizeEmail(email), orphanUserIds: ownerIds })
  );
  await releaseEmailClaimsFromOthers(userId, email);
  return true;
}

async function assertPersonalEmailAvailableForUser(userId, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) {
    throw new Error('Valid email address is required');
  }

  let owner = await findEmailOwner(normalized, { excludeUserId: userId });
  if (owner) {
    if (owner.entity === 'admin') {
      throw new Error(
        'This email is already linked with another account. Use a different email or log in with that account.'
      );
    }
    const released = await tryReleaseOrphanEmailClaims(userId, normalized);
    if (!released) {
      throw new Error(
        'This email is already linked with another account. Use a different email or log in with that account.'
      );
    }
    owner = await findEmailOwner(normalized, { excludeUserId: userId });
    if (owner) {
      throw new Error(
        'This email is already linked with another account. Use a different email or log in with that account.'
      );
    }
  }

  return normalized;
}

async function assertEmailAvailable(email, opts = {}) {
  const normalized = normalizeEmail(email);
  if (!normalized) {
    throw new Error('Valid email address is required');
  }
  const owner = await findEmailOwner(normalized, opts);
  if (owner) {
    throw new Error('This email is already registered. Use a different email.');
  }
  return normalized;
}

async function assertMobileAvailable(mobile, opts = {}) {
  const normalized = normalizeMobile(mobile);
  if (!normalized) {
    throw new Error('Valid 10-digit mobile number is required');
  }
  const owner = await findMobileOwner(normalized, opts);
  if (owner) {
    throw new Error('This mobile number is already registered. Use a different number.');
  }
  return normalized;
}

async function isEmailRegisteredForOtherUser(identifier, excludeUserId = null) {
  const normalized = normalizeEmail(identifier);
  if (!normalized) return false;
  const owner = await findEmailOwner(normalized, { excludeUserId });
  return !!owner;
}

async function isMobileRegisteredForOtherUser(identifier, excludeUserId = null) {
  const normalized = normalizeMobile(identifier);
  if (!normalized) return false;
  const owner = await findMobileOwner(normalized, { excludeUserId });
  return !!owner;
}

module.exports = {
  normalizeEmail,
  normalizeMobile,
  findEmailOwner,
  findMobileOwner,
  assertPersonalEmailAvailableForUser,
  assertEmailAvailable,
  assertMobileAvailable,
  isEmailRegisteredForOtherUser,
  isMobileRegisteredForOtherUser,
  isSafeOrphanEmailShell,
  tryReleaseOrphanEmailClaims,
  releaseEmailClaimsFromOthers,
};
