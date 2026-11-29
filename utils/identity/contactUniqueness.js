/**
 * Shared rules for personal / alternate / reference mobiles.
 * Within one customer they must all differ; none may match another customer's primary.
 */
const db = require('../../config/database');
const TABLES = require('../../config/tables');

function normalizeIndianMobile(mobile) {
  if (mobile === null || mobile === undefined) return '';
  const digits = String(mobile).replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

function isValidIndianMobile(mobile) {
  return /^[6-9]\d{9}$/.test(normalizeIndianMobile(mobile));
}

function httpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

/**
 * Primary + alternate for a user (login + profile).
 */
async function getOwnContactMobiles(userId) {
  const [user, profile] = await Promise.all([
    db.select(TABLES.USERS, 'mobile', 'id = ?', [userId]),
    db.select(TABLES.USER_PROFILES, 'mobile, alternate_mobile', 'user_id = ?', [userId]),
  ]);
  return {
    primary: normalizeIndianMobile(user?.mobile || profile?.mobile),
    alternate: normalizeIndianMobile(profile?.alternate_mobile),
  };
}

async function getOwnReferenceMobiles(userId, { excludeReferenceId = null } = {}) {
  const rows = await db.selectAll(
    TABLES.REFERENCE_DETAILS,
    'id, reference_mobile',
    'user_id = ?',
    [userId]
  );
  return (rows || [])
    .filter((r) => !excludeReferenceId || Number(r.id) !== Number(excludeReferenceId))
    .map((r) => normalizeIndianMobile(r.reference_mobile))
    .filter((m) => m.length === 10);
}

async function isOtherCustomerPrimary(mobile, excludeUserId) {
  const normalized = normalizeIndianMobile(mobile);
  if (!isValidIndianMobile(normalized)) return false;
  const [ownerUser, ownerProfile] = await Promise.all([
    db.select(TABLES.USERS, 'id', 'mobile = ? AND id != ?', [normalized, excludeUserId]),
    db.select(TABLES.USER_PROFILES, 'user_id', 'mobile = ? AND user_id != ?', [normalized, excludeUserId]),
  ]);
  return !!(ownerUser || ownerProfile);
}

/**
 * Validate a candidate mobile for a role on this customer.
 * @param {'alternate'|'reference'} role
 */
async function assertUniqueContactMobile(userId, mobile, role, options = {}) {
  const normalized = normalizeIndianMobile(mobile);
  if (!normalized) {
    if (role === 'alternate' && options.allowEmpty) return null;
    throw httpError('Enter a valid 10-digit mobile number starting with 6-9');
  }
  if (!isValidIndianMobile(normalized)) {
    throw httpError('Enter a valid 10-digit mobile number starting with 6-9');
  }

  const own = await getOwnContactMobiles(userId);
  const refs = await getOwnReferenceMobiles(userId, {
    excludeReferenceId: options.excludeReferenceId,
  });

  if (role === 'alternate') {
    if (own.primary && normalized === own.primary) {
      throw httpError('This number is already used as the primary mobile. Use a different number.');
    }
    if (refs.includes(normalized)) {
      throw httpError('This number is already used as a reference. Use a different number.');
    }
  }

  if (role === 'reference') {
    if (own.primary && normalized === own.primary) {
      throw httpError('This number is already used as the primary mobile. Use a different contact.');
    }
    if (own.alternate && normalized === own.alternate) {
      throw httpError('This number is already used as the alternate mobile. Use a different contact.');
    }
    if (refs.includes(normalized)) {
      throw httpError('This number is already used as another reference. Use a different contact.');
    }
  }

  if (await isOtherCustomerPrimary(normalized, userId)) {
    throw httpError(
      role === 'alternate'
        ? 'This number is already registered as another customer’s primary mobile.'
        : 'This number is already registered as an Immediate Salary customer. Provide a different contact.'
    );
  }

  return normalized;
}

module.exports = {
  normalizeIndianMobile,
  isValidIndianMobile,
  getOwnContactMobiles,
  getOwnReferenceMobiles,
  isOtherCustomerPrimary,
  assertUniqueContactMobile,
};
