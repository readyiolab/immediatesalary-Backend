const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { normalizeIndianMobile, isValidIndianMobile } = require('../../../utils/identity/contactUniqueness');

/**
 * Resolve a 10-digit Indian mobile for Digitap AA / Bank Data consent.
 * Fallback: users.mobile → profile.mobile → profile.alternate_mobile → reference contact.
 */
async function resolveCustomerMobileForConsent(userId) {
  const [user, profile] = await Promise.all([
    db.select(TABLES.USERS, 'mobile', 'id = ?', [userId]),
    db.select(TABLES.USER_PROFILES, 'mobile, alternate_mobile', 'user_id = ?', [userId]),
  ]);

  const candidates = [user?.mobile, profile?.mobile, profile?.alternate_mobile];
  for (const raw of candidates) {
    const mobile = normalizeIndianMobile(raw);
    if (isValidIndianMobile(mobile)) return mobile;
  }

  const refs = await db.selectAll(
    TABLES.REFERENCE_DETAILS,
    'reference_mobile',
    'user_id = ?',
    [userId]
  );
  for (const row of refs || []) {
    const mobile = normalizeIndianMobile(row.reference_mobile);
    if (isValidIndianMobile(mobile)) return mobile;
  }

  return null;
}

module.exports = { resolveCustomerMobileForConsent };
