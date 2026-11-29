const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { getCatalog, getAllPermissionCodes } = require('../../../../config/permissionCatalog');

function normalizePermRow(row) {
  if (!row) return null;
  return {
    permission_code: row.permission_code,
    can_view: row.can_view ? 1 : 0,
    can_create: row.can_create ? 1 : 0,
    can_edit: row.can_edit ? 1 : 0,
    can_delete: row.can_delete ? 1 : 0,
  };
}

function permissionsToMap(permissions = []) {
  const map = {};
  for (const p of permissions) {
    map[p.permission_code] = normalizePermRow(p);
  }
  return map;
}

function buildCatalogPermissionList(rows = []) {
  const rowMap = permissionsToMap(rows);
  return getAllPermissionCodes().map((code) => {
    const row = rowMap[code];
    return row || {
      permission_code: code,
      can_view: 0,
      can_create: 0,
      can_edit: 0,
      can_delete: 0,
    };
  });
}

function mergeRoleWithOverrides(rolePermissions = [], userOverrides = []) {
  const roleMap = permissionsToMap(rolePermissions);
  const overrideMap = permissionsToMap(userOverrides);
  const codes = new Set([
    ...Object.keys(roleMap),
    ...Object.keys(overrideMap),
  ]);

  const effective = [];
  for (const code of codes) {
    const base = roleMap[code] || {
      permission_code: code,
      can_view: 0,
      can_create: 0,
      can_edit: 0,
      can_delete: 0,
    };
    const override = overrideMap[code];
    effective.push(override ? { ...base, ...override, permission_code: code } : { ...base });
  }
  return effective;
}

const PERM_L1 = new Map();
const PERM_L1_TTL_MS = 300000; // 5 minutes (matches SESSION_L1_ADMIN_TTL_MS)

function invalidateAdminPermissionCache(adminId) {
  if (adminId) {
    PERM_L1.delete(String(adminId));
  } else {
    PERM_L1.clear();
  }
}

class PermissionService {
  getCatalog() {
    return getCatalog();
  }

  invalidateCache(adminId) {
    invalidateAdminPermissionCache(adminId);
  }

  async getAdminPermissions(adminId) {
    return db.selectAll(
      TABLES.ADMIN_PERMISSIONS,
      'permission_code, can_view, can_create, can_edit, can_delete',
      'admin_id = ?',
      [adminId]
    );
  }

  async hasCustomPermissions(adminId) {
    const count = await db.count(TABLES.ADMIN_PERMISSIONS, 'admin_id = ?', [adminId]);
    return count > 0;
  }

  async getEffectivePermissionsForAdmin(adminId, roleId = null) {
    if (!adminId) {
      return { permissions: [], has_custom_permissions: false };
    }

    const cacheKey = String(adminId);
    const now = Date.now();
    const hit = PERM_L1.get(cacheKey);
    if (hit && now - hit.ts < PERM_L1_TTL_MS) {
      return hit.data;
    }

    let resolvedRoleId = roleId;
    if (!resolvedRoleId) {
      const admin = await db.select(TABLES.ADMINS, 'role_id', 'id = ?', [adminId]);
      resolvedRoleId = admin?.role_id || null;
    }

    const [rolePermissions, userOverrides] = await Promise.all([
      resolvedRoleId
        ? db.selectAll(TABLES.ROLE_PERMISSIONS, 'permission_code, can_view, can_create, can_edit, can_delete', 'role_id = ?', [resolvedRoleId])
        : Promise.resolve([]),
      this.getAdminPermissions(adminId),
    ]);
    const hasCustom = (userOverrides || []).length > 0;

    const effective = {
      permissions: hasCustom
        ? buildCatalogPermissionList(userOverrides)
        : mergeRoleWithOverrides(rolePermissions, []),
      has_custom_permissions: hasCustom,
    };

    PERM_L1.set(cacheKey, { data: effective, ts: now });
    return effective;
  }

  async saveAdminPermissions(adminId, permissions) {
    invalidateAdminPermissionCache(adminId);
    await db.delete(TABLES.ADMIN_PERMISSIONS, 'admin_id = ?', [adminId]);

    const rows = (permissions || []).filter((perm) => perm?.permission_code);
    if (!rows.length) return;

    const placeholders = rows.map(() => '(?, ?, ?, ?, ?, ?)').join(', ');
    const params = [];
    for (const perm of rows) {
      params.push(
        adminId,
        perm.permission_code,
        perm.can_view ? 1 : 0,
        perm.can_create ? 1 : 0,
        perm.can_edit ? 1 : 0,
        perm.can_delete ? 1 : 0
      );
    }
    await db.queryAll(
      `INSERT INTO ${TABLES.ADMIN_PERMISSIONS}
        (admin_id, permission_code, can_view, can_create, can_edit, can_delete)
       VALUES ${placeholders}`,
      params
    );
  }

  async getAdminUserById(adminId) {
    const query = `
      SELECT a.id, a.uuid, a.full_name, a.username, a.avatar_url, a.email, a.mobile,
             a.role, a.role_id, a.parent_admin_id, a.status, a.last_login, a.created_at, a.updated_at,
             r.role_code, r.role_name
      FROM ${TABLES.ADMINS} a
      LEFT JOIN ${TABLES.ROLES} r ON a.role_id = r.id
      WHERE a.id = ?
    `;
    const rows = await db.queryAll(query, [adminId]);
    if (!rows.length) {
      throw new Error('Admin user not found');
    }

    const admin = rows[0];
    const [rolePermissions, userOverrides] = await Promise.all([
      admin.role_id
        ? db.selectAll(TABLES.ROLE_PERMISSIONS, '*', 'role_id = ?', [admin.role_id])
        : Promise.resolve([]),
      this.getAdminPermissions(adminId),
    ]);

    admin.role_permissions = rolePermissions;
    admin.user_overrides = userOverrides;
    admin.has_custom_permissions = userOverrides.length > 0;
    admin.effective_permissions = admin.has_custom_permissions
      ? buildCatalogPermissionList(userOverrides)
      : mergeRoleWithOverrides(rolePermissions, []);

    return admin;
  }

  async listAdminUsers(filters = {}) {
    const page = Math.max(1, parseInt(filters.page || 1, 10));
    const limit = Math.min(100, Math.max(1, parseInt(filters.limit || 15, 10)));
    const offset = (page - 1) * limit;
    const q = String(filters.q || filters.search || '').trim();

    const where = [];
    const params = [];

    if (q) {
      const like = `%${q}%`;
      where.push(`(
        a.full_name LIKE ? OR a.username LIKE ? OR a.email LIKE ? OR a.mobile LIKE ?
        OR r.role_name LIKE ?
      )`);
      params.push(like, like, like, like, like);
    }

    if (filters.role) {
      where.push('COALESCE(r.role_code, a.role) = ?');
      params.push(String(filters.role));
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const needsRoleJoin = Boolean(q) || Boolean(filters.role);

    const countFrom = `
      FROM ${TABLES.ADMINS} a
      ${needsRoleJoin ? `LEFT JOIN ${TABLES.ROLES} r ON a.role_id = r.id` : ''}
    `;

    const selectFrom = `
      FROM ${TABLES.ADMINS} a
      LEFT JOIN ${TABLES.ROLES} r ON a.role_id = r.id
    `;

    const [countRow, admins] = await Promise.all([
      db.query(`SELECT COUNT(*) AS total ${countFrom} ${whereSql}`, params),
      db.queryAll(
        `SELECT a.id, a.full_name, a.username, a.avatar_url, a.email, a.mobile,
                a.role, a.role_id, a.parent_admin_id, a.status, a.created_at, a.updated_at,
                r.role_code, r.role_name,
                EXISTS (
                  SELECT 1 FROM ${TABLES.ADMIN_PERMISSIONS} ap
                  WHERE ap.admin_id = a.id
                  LIMIT 1
                ) AS has_overrides
         ${selectFrom}
         ${whereSql}
         ORDER BY a.created_at DESC
         LIMIT ? OFFSET ?`,
        [...params, limit, offset]
      ),
    ]);

    const total = Number(countRow?.total || 0);
    const users = (admins || []).map((a) => ({
      ...a,
      has_custom_permissions: Number(a.has_overrides) === 1,
    }));

    return {
      users,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }
}

module.exports = {
  permissionService: new PermissionService(),
  invalidateAdminPermissionCache,
  mergeRoleWithOverrides,
  buildCatalogPermissionList,
  permissionsToMap,
  normalizePermRow,
};
