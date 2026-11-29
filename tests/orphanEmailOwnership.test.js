/**
 * Orphan email reclaim after SMS-outage email login → later mobile OTP login.
 * Mobile-verified user may take an email stuck on a shell with no verified mobile
 * and no non-draft loan apps. Real dual accounts stay blocked.
 */

jest.mock('../config/database', () => ({
  select: jest.fn(),
  update: jest.fn(),
  insert: jest.fn(),
  upsert: jest.fn(),
  query: jest.fn(),
  queryAll: jest.fn(),
  count: jest.fn(),
  delete: jest.fn(),
}));

const db = require('../config/database');
const {
  assertPersonalEmailAvailableForUser,
  tryReleaseOrphanEmailClaims,
  isSafeOrphanEmailShell,
} = require('../utils/identity/emailOwnership');

const USER_ID = 10;
const ORPHAN_ID = 99;
const EMAIL = 'gunnamkarthik@gmail.com';

function mockShell({
  currentMobileVerified = 1,
  orphanMobileVerified = 0,
  orphanNonDraftApp = false,
  ownerIds = [{ id: ORPHAN_ID }],
  findOwnerAfterRelease = null,
  adminOwner = false,
}) {
  db.select.mockImplementation(async (table, _cols, _where, params) => {
    const id = Number(params?.[0]);
    if (table === 'tbl_users') {
      if (id === USER_ID) {
        return { id: USER_ID, is_mobile_verified: currentMobileVerified ? 1 : 0 };
      }
      if (id === ORPHAN_ID) {
        return {
          id: ORPHAN_ID,
          is_mobile_verified: orphanMobileVerified ? 1 : 0,
          is_email_verified: 1,
          mobile: null,
          email: EMAIL,
          status: 'active',
        };
      }
    }
    return null;
  });

  db.query.mockImplementation(async (sql) => {
    if (sql.includes('FROM tbl_admins') || sql.includes('tbl_admins')) {
      return adminOwner ? { id: 1 } : null;
    }
    if (sql.includes('email_normalized') && sql.includes('FROM tbl_users')) {
      return findOwnerAfterRelease === 'cleared' ? null : { id: ORPHAN_ID };
    }
    if (sql.includes('personal_email_normalized')) {
      return findOwnerAfterRelease === 'cleared' ? null : null;
    }
    if (sql.includes('application_status')) {
      return orphanNonDraftApp ? { id: 1 } : null;
    }
    return null;
  });

  let releaseDone = false;
  db.queryAll.mockImplementation(async (sql) => {
    if (sql.includes('SELECT DISTINCT u.id')) {
      return ownerIds;
    }
    if (sql.includes('UPDATE') && (sql.includes('email = NULL') || sql.includes('personal_email = NULL'))) {
      releaseDone = true;
      findOwnerAfterRelease = 'cleared';
      return { affectedRows: 1 };
    }
    return { affectedRows: 0 };
  });

  return () => releaseDone;
}

describe('orphan email ownership reclaim', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('isSafeOrphanEmailShell false when owner has verified mobile', async () => {
    mockShell({ orphanMobileVerified: 1 });
    await expect(isSafeOrphanEmailShell(ORPHAN_ID)).resolves.toBe(false);
  });

  test('isSafeOrphanEmailShell false when owner has non-draft loan app', async () => {
    mockShell({ orphanNonDraftApp: true });
    await expect(isSafeOrphanEmailShell(ORPHAN_ID)).resolves.toBe(false);
  });

  test('isSafeOrphanEmailShell true for email-only shell', async () => {
    mockShell({ orphanMobileVerified: 0, orphanNonDraftApp: false });
    await expect(isSafeOrphanEmailShell(ORPHAN_ID)).resolves.toBe(true);
  });

  test('mobile-verified user reclaims orphan email via assert', async () => {
    const wasReleased = mockShell({
      currentMobileVerified: 1,
      orphanMobileVerified: 0,
      findOwnerAfterRelease: null,
    });

    // First findEmailOwner hits orphan; after release, re-check returns null
    let findCalls = 0;
    db.query.mockImplementation(async (sql) => {
      if (sql.includes('application_status')) return null;
      if (sql.includes('FROM tbl_admins') || sql.includes('tbl_admins')) return null;
      if (sql.includes('email_normalized') && sql.includes('tbl_users')) {
        findCalls += 1;
        return findCalls === 1 ? { id: ORPHAN_ID } : null;
      }
      if (sql.includes('personal_email_normalized')) return null;
      return null;
    });

    await expect(assertPersonalEmailAvailableForUser(USER_ID, EMAIL)).resolves.toBe(EMAIL);

    expect(wasReleased()).toBe(true);
    const releaseSql = db.queryAll.mock.calls.map(([sql]) => sql);
    expect(releaseSql.some((s) => s.includes('tbl_users') && s.includes('email = NULL'))).toBe(true);
    expect(releaseSql.some((s) => s.includes('tbl_user_profiles') && s.includes('personal_email = NULL'))).toBe(
      true
    );
  });

  test('still blocked when other owner has verified mobile', async () => {
    mockShell({ orphanMobileVerified: 1 });

    db.query.mockImplementation(async (sql) => {
      if (sql.includes('application_status')) return null;
      if (sql.includes('tbl_admins')) return null;
      if (sql.includes('email_normalized') && sql.includes('tbl_users')) {
        return { id: ORPHAN_ID };
      }
      return null;
    });

    await expect(assertPersonalEmailAvailableForUser(USER_ID, EMAIL)).rejects.toThrow(
      /already linked with another account/i
    );
    const releaseSql = db.queryAll.mock.calls.map(([sql]) => sql);
    expect(releaseSql.some((s) => s.includes('email = NULL'))).toBe(false);
  });

  test('still blocked when other owner has non-draft app', async () => {
    mockShell({ orphanNonDraftApp: true });

    db.query.mockImplementation(async (sql) => {
      if (sql.includes('application_status')) return { id: 1 };
      if (sql.includes('tbl_admins')) return null;
      if (sql.includes('email_normalized') && sql.includes('tbl_users')) {
        return { id: ORPHAN_ID };
      }
      return null;
    });

    await expect(assertPersonalEmailAvailableForUser(USER_ID, EMAIL)).rejects.toThrow(
      /already linked with another account/i
    );
  });

  test('non-mobile-verified current user cannot reclaim', async () => {
    mockShell({ currentMobileVerified: 0, orphanMobileVerified: 0 });

    db.query.mockImplementation(async (sql) => {
      if (sql.includes('application_status')) return null;
      if (sql.includes('tbl_admins')) return null;
      if (sql.includes('email_normalized') && sql.includes('tbl_users')) {
        return { id: ORPHAN_ID };
      }
      return null;
    });

    await expect(tryReleaseOrphanEmailClaims(USER_ID, EMAIL)).resolves.toBe(false);
    await expect(assertPersonalEmailAvailableForUser(USER_ID, EMAIL)).rejects.toThrow(
      /already linked with another account/i
    );
  });

  test('admin email collision is never released', async () => {
    mockShell({ adminOwner: true, ownerIds: [] });

    db.query.mockImplementation(async (sql) => {
      if (sql.includes('tbl_users') && sql.includes('email_normalized')) return null;
      if (sql.includes('personal_email_normalized')) return null;
      if (sql.includes('tbl_admins')) return { id: 7 };
      return null;
    });

    await expect(assertPersonalEmailAvailableForUser(USER_ID, EMAIL)).rejects.toThrow(
      /already linked with another account/i
    );
  });
});
