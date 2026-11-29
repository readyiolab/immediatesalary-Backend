const { db, bcrypt, TABLES, ADMIN_STATUS, generateUUID } = require('../shared/shared');
const {
  assertEmailAvailable,
  assertMobileAvailable,
  normalizeEmail,
} = require('../../../../utils/identity/emailOwnership');
const { permissionService } = require('../roles/permissionService');
const staffSecurity = require('./staffSecurityService');
const staffAuthFlow = require('./staffAuthFlow');
const { DISABLED_ROLE_CODES } = require('../../../../utils/auth/staffSecurityPolicy');

module.exports = {
  async adminRegisterWithPassword(email, password, fullName, mobile) {
    const normalizedEmail = await assertEmailAvailable(email);
    const normalizedMobile = await assertMobileAvailable(mobile);

    const hashedPassword = await bcrypt.hash(password, 10);

    const result = await db.insert(TABLES.ADMINS, {
      uuid: generateUUID(),
      full_name: fullName,
      mobile: normalizedMobile,
      email: normalizedEmail,
      password: hashedPassword,
      role: 'admin',
      status: ADMIN_STATUS.ACTIVE,
      is_email_verified: 0
    });

    return {
      admin: {
        id: result.insertId,
        fullName,
        email: normalizedEmail,
        mobile: normalizedMobile,
        role: 'admin'
      }
    };
  },

  async adminLoginWithPassword(identifier, password, req = {}) {
    const tStart = Date.now();
    const loginId = String(identifier || '').trim();
    if (!loginId) {
      throw new Error(staffAuthFlow.GENERIC_LOGIN_ERROR);
    }

    try {
      await staffSecurity.assertNotLocked(loginId);
    } catch (err) {
      if (err.locked) {
        const ctx = await staffSecurity.contextFromRequest(req);
        staffSecurity.recordAudit({
          ...ctx,
          accountLabel: staffSecurity.maskAccount(loginId),
          eventType: 'ACCOUNT_LOCKED',
          outcome: 'blocked',
          failureCategory: 'locked',
          authMethod: 'password',
        }).catch((e) => console.warn('[StaffAudit] Lock audit error:', e.message));
      }
      throw new Error(staffAuthFlow.GENERIC_LOGIN_ERROR);
    }

    const isEmail = loginId.includes('@');
    const whereClause = isEmail
      ? 'LOWER(TRIM(a.email)) = LOWER(TRIM(?))'
      : 'LOWER(TRIM(a.username)) = LOWER(TRIM(?))';

    const [admin, ctx] = await Promise.all([
      db.query(
        `SELECT a.id, a.uuid, a.full_name, a.username, a.email, a.mobile, a.password, a.role, a.role_id, a.status,
                a.two_factor_enabled, a.two_factor_secret,
                COALESCE(r.role_name, a.role, 'Admin') as role_name,
                COALESCE(r.role_code, a.role, 'admin') as role_code
         FROM ${TABLES.ADMINS} a 
         LEFT JOIN tbl_roles r ON a.role_id = r.id
         WHERE ${whereClause}`,
        [loginId]
      ),
      staffSecurity.contextFromRequest(req),
    ]);

    const fail = async (category, eventType = 'LOGIN_FAILURE') => {
      const attempts = await staffSecurity.noteFailure(loginId);
      staffSecurity.recordAudit({
        ...ctx,
        adminId: admin?.id || null,
        accountLabel: staffSecurity.maskAccount(admin?.email || loginId),
        roleCode: admin?.role_code || null,
        eventType: attempts >= 8 ? 'ACCOUNT_LOCKED' : eventType,
        outcome: attempts >= 8 ? 'blocked' : 'failure',
        failureCategory: category,
        authMethod: 'password',
        riskFlags: attempts >= 3 ? ['repeated_failures'] : [],
      }).catch((e) => console.warn('[StaffAudit] Fail audit error:', e.message));
      throw new Error(staffAuthFlow.GENERIC_LOGIN_ERROR);
    };

    if (!admin || !admin.password) {
      await fail(admin ? 'password_not_set' : 'invalid_credentials');
    }

    if (admin.status !== ADMIN_STATUS.ACTIVE) {
      staffSecurity.recordAudit({
        ...ctx,
        adminId: admin.id,
        accountLabel: staffSecurity.maskAccount(admin.email || loginId),
        roleCode: admin.role_code,
        eventType: 'ACCESS_DENIED',
        outcome: 'blocked',
        failureCategory: 'inactive',
        authMethod: 'password',
      }).catch((e) => console.warn('[StaffAudit] Inactive audit error:', e.message));
      throw new Error('Your admin account is inactive. Please contact your super admin.');
    }

    const roleCode = String(admin.role_code || '').trim().toLowerCase().replace(/\s+/g, '_');
    if (DISABLED_ROLE_CODES.has(roleCode)) {
      staffSecurity.recordAudit({
        ...ctx,
        adminId: admin.id,
        accountLabel: staffSecurity.maskAccount(admin.email || loginId),
        roleCode: admin.role_code,
        eventType: 'ACCESS_DENIED',
        outcome: 'blocked',
        failureCategory: 'role_retired',
        authMethod: 'password',
      }).catch((e) => console.warn('[StaffAudit] Retired audit error:', e.message));
      throw new Error('This role has been retired. Please contact your super admin.');
    }

    const isValidPassword = await bcrypt.compare(password, admin.password);
    if (!isValidPassword) {
      await fail('invalid_credentials');
    }

    const result = await staffAuthFlow.completePasswordLogin(admin, req, ctx);
    console.log(`[AUTH_PERF] Step 1 (Password Auth) completed in ${Date.now() - tStart}ms (step: ${result.step || 'authenticated'})`);
    return result;
  },

  async changeAdminPassword(adminId, currentPassword, newPassword) {
    const admin = await db.select(TABLES.ADMINS, 'id, password', 'id = ?', [adminId]);
    if (!admin) {
      throw new Error('Admin not found');
    }

    if (!admin.password) {
      throw new Error('No password set. Please set a password first.');
    }

    const isValid = await bcrypt.compare(currentPassword, admin.password);
    if (!isValid) {
      throw new Error('Current password is incorrect');
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await db.update(TABLES.ADMINS, { password: hashedPassword }, 'id = ?', [adminId]);

    return { success: true };
  },

  async getAdminProfile(adminId) {
    const admin = await db.queryAll(`
      SELECT a.id, a.uuid, a.full_name, a.email, a.mobile, a.role as raw_role, a.status, a.last_login, a.created_at, 
             COALESCE(r.role_code, a.role, 'admin') as role_code
      FROM tbl_admins a
      LEFT JOIN tbl_roles r ON a.role_id = r.id
      WHERE a.id = ?
    `, [adminId]);

    if (!admin || admin.length === 0) {
      throw new Error('Admin not found');
    }

    const adminData = admin[0];

    const roleCode = String(adminData.role_code || 'admin')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '_');

    const profile = {
      id: adminData.id,
      uuid: adminData.uuid,
      fullName: adminData.full_name,
      email: adminData.email,
      mobile: adminData.mobile,
      role: roleCode,
      role_code: roleCode,
      rawRole: adminData.raw_role,
      status: adminData.status,
      lastLogin: adminData.last_login,
      createdAt: adminData.created_at
    };

    if (roleCode === 'credit_manager') {
      const creditBucketAdminService = require('../allocation/creditBucketAdminService');
      profile.creditBuckets = await creditBucketAdminService.getCreditManagerBucketFlags(adminId);
    }

    const { permissions, has_custom_permissions } = await permissionService.getEffectivePermissionsForAdmin(adminId);
    profile.permissions = permissions;
    profile.has_custom_permissions = has_custom_permissions;

    return profile;
  }
};
