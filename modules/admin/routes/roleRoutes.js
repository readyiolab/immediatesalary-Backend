const express = require('express');
const router = express.Router();
const roleService = require('../services/roles/roleService');
const { permissionService } = require('../services/roles/permissionService');
const {
  authenticate,
  adminOnly,
  superAdminOnly,
  operatorAdminOnly,
  staffDirectoryRead,
  invalidateAdminStatusCache,
} = require('../../../middleware/authMiddleware');
const { cacheMiddleware, clearCache } = require('../../../middleware/cacheMiddleware');
const staffSecurity = require('../services/auth/staffSecurityService');
const bcrypt = require('bcryptjs');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { handleDatabaseError } = require('../../../utils/common/helpers');
const {
  assertEmailAvailable,
  assertMobileAvailable,
} = require('../../../utils/identity/emailOwnership');
const { DISABLED_ROLE_CODES } = require('../../../utils/auth/staffSecurityPolicy');

function isDisabledRoleCode(roleCode) {
  return DISABLED_ROLE_CODES.has(
    String(roleCode || '').trim().toLowerCase().replace(/\s+/g, '_')
  );
}

function actorRoleCode(req) {
  return String(req.user?.role_code || req.user?.role || '').trim().toLowerCase();
}

function orgAdminBlockedFromSuperAdmin(req, res, targetRoleCode) {
  if (actorRoleCode(req) !== 'org_admin') return false;
  if (String(targetRoleCode || '').toLowerCase() !== 'super_admin') return false;
  res.status(403).json({ status: 0, message: 'Admin cannot change a Super Admin account' });
  return true;
}

/** Org Admin may manage roles, but must never create/edit/delete the Super Admin role. */
function orgAdminBlockedFromSuperAdminRole(req, res, targetRoleCode) {
  if (actorRoleCode(req) !== 'org_admin') return false;
  if (String(targetRoleCode || '').toLowerCase() !== 'super_admin') return false;
  res.status(403).json({ status: 0, message: 'Admin cannot change the Super Admin role' });
  return true;
}

async function resolveExecutiveManager(roleCode, parentAdminId) {
  if (roleCode !== 'collection_executive') {
    return parentAdminId ? parseInt(parentAdminId, 10) : null;
  }
  const managerId = parseInt(parentAdminId, 10);
  if (!managerId) {
    throw new Error('A collection executive must report to a collection manager');
  }
  const rows = await db.queryAll(
    `SELECT a.id
     FROM ${TABLES.ADMINS} a
     LEFT JOIN ${TABLES.ROLES} r ON r.id = a.role_id
     WHERE a.id = ? AND a.status = 'active'
       AND COALESCE(r.role_code, a.role) = 'collection_manager'
     LIMIT 1`,
    [managerId]
  );
  if (!rows?.length) {
    throw new Error('Reports to must be an active collection manager');
  }
  return managerId;
}

// ==========================================
// STATIC ROUTES (must be before /:id)
// ==========================================

router.get('/statuses/all', authenticate, adminOnly, cacheMiddleware(300), async (req, res) => {
  try {
    const statuses = await roleService.getAllStatuses();
    res.json({ status: 1, message: 'Statuses fetched successfully', data: statuses });
  } catch (error) {
    console.error('Get statuses error:', error);
    res.status(500).json({ status: 0, message: error.message });
  }
});

router.get('/statuses/my-access', authenticate, adminOnly, cacheMiddleware(300), async (req, res) => {
  try {
    const admin = await db.select(TABLES.ADMINS, 'role_id', 'id = ?', [req.user.id]);
    if (!admin || !admin.role_id) {
      return res.status(400).json({ status: 0, message: 'Admin role not configured' });
    }
    const statuses = await roleService.getStatusesForRole(admin.role_id);
    res.json({ status: 1, message: 'Statuses fetched successfully', data: statuses });
  } catch (error) {
    console.error('Get my statuses error:', error);
    res.status(500).json({ status: 0, message: error.message });
  }
});

router.get('/users/all', authenticate, staffDirectoryRead, cacheMiddleware(300), async (req, res) => {
  try {
    const result = await permissionService.listAdminUsers(req.query);
    res.json({ status: 1, message: 'Admin users fetched successfully', data: result });
  } catch (error) {
    console.error('Get admin users error:', error);
    res.status(500).json({ status: 0, message: error.message });
  }
});

router.get('/users/:id', authenticate, staffDirectoryRead, async (req, res) => {
  try {
    const admin = await permissionService.getAdminUserById(req.params.id);
    res.json({ status: 1, message: 'Admin user fetched successfully', data: admin });
  } catch (error) {
    console.error('Get admin user error:', error);
    res.status(404).json({ status: 0, message: error.message });
  }
});

router.post('/users', authenticate, superAdminOnly, async (req, res) => {
  try {
    const {
      full_name, email, mobile, password, role_id, username,
      avatar_url, status, assigned_statuses, permissions, customize_permissions,
    } = req.body;

    if (!full_name || !email || !password || !role_id) {
      return res.status(400).json({
        status: 0,
        message: 'Full name, email, password, and role are required',
      });
    }

    let normalizedEmail;
    let normalizedMobile = null;
    try {
      normalizedEmail = await assertEmailAvailable(email);
      if (mobile) {
        normalizedMobile = await assertMobileAvailable(mobile);
      }
    } catch (uniqErr) {
      return res.status(400).json({ status: 0, message: uniqErr.message });
    }

    if (username) {
      const existingUsername = await db.select(TABLES.ADMINS, 'id', 'username = ?', [username]);
      if (existingUsername) {
        return res.status(400).json({ status: 0, message: 'Username already taken' });
      }
    }

    const role = await roleService.getRoleById(role_id);
    if (!role || !Number(role.is_active)) {
      return res.status(400).json({ status: 0, message: 'Invalid role' });
    }
    if (isDisabledRoleCode(role.role_code)) {
      return res.status(400).json({ status: 0, message: 'This role has been retired' });
    }
    if (orgAdminBlockedFromSuperAdmin(req, res, role.role_code)) return;

    let parentAdminId = null;
    try {
      parentAdminId = await resolveExecutiveManager(role.role_code, req.body.parent_admin_id);
    } catch (managerErr) {
      return res.status(400).json({ status: 0, message: managerErr.message });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const uuid = require('crypto').randomUUID();

    const result = await db.insert(TABLES.ADMINS, {
      uuid,
      full_name,
      username: username || null,
      avatar_url: avatar_url || null,
      email: normalizedEmail,
      mobile: normalizedMobile || `ADMIN-${Date.now()}`,
      password: hashedPassword,
      role: role.role_code,
      role_id,
      parent_admin_id: parentAdminId,
      assigned_statuses: assigned_statuses ? JSON.stringify(assigned_statuses) : null,
      status: status || 'active',
      created_by: req.user.id,
    });

    if (customize_permissions && permissions && Array.isArray(permissions)) {
      await permissionService.saveAdminPermissions(result.insertId, permissions);
    }

    await clearCache(req.user.id);
    await clearCache(result.insertId);

    res.status(201).json({
      status: 1,
      message: 'Admin user created successfully',
      data: { id: result.insertId, full_name, email: normalizedEmail, role: role.role_name },
    });
  } catch (error) {
    console.error('Create admin user error:', error);
    return handleDatabaseError(res, error);
  }
});

router.put('/users/:id', authenticate, superAdminOnly, async (req, res) => {
  try {
    const {
      full_name, email, mobile, role_id, status, assigned_statuses,
      username, avatar_url, password, permissions, customize_permissions,
    } = req.body;
    const adminId = req.params.id;

    const existing = await db.select(TABLES.ADMINS, '*', 'id = ?', [adminId]);
    if (!existing) {
      return res.status(404).json({ status: 0, message: 'Admin user not found' });
    }

    if (existing.role === 'super_admin' && req.user.id === parseInt(adminId)) {
      const newRole = role_id ? await roleService.getRoleById(role_id) : null;
      if (newRole && newRole.role_code !== 'super_admin') {
        return res.status(400).json({ status: 0, message: 'Cannot remove your own super_admin role' });
      }
    }

    if (username && username !== existing.username) {
      const existingUsername = await db.select(TABLES.ADMINS, 'id', 'username = ? AND id != ?', [username, adminId]);
      if (existingUsername) {
        return res.status(400).json({ status: 0, message: 'Username already taken' });
      }
    }

    try {
      if (email !== undefined && email !== existing.email) {
        await assertEmailAvailable(email, { excludeAdminId: Number(adminId) });
      }
      if (mobile !== undefined && mobile !== existing.mobile) {
        await assertMobileAvailable(mobile, { excludeAdminId: Number(adminId) });
      }
    } catch (uniqErr) {
      return res.status(400).json({ status: 0, message: uniqErr.message });
    }

    const updateData = {};
    if (full_name !== undefined) updateData.full_name = full_name;
    if (email !== undefined) {
      const { normalizeEmail } = require('../../../utils/identity/emailOwnership');
      updateData.email = normalizeEmail(email) || email;
    }
    if (mobile !== undefined) updateData.mobile = mobile;
    if (status !== undefined) updateData.status = status;
    if (username !== undefined) updateData.username = username || null;
    if (avatar_url !== undefined) updateData.avatar_url = avatar_url || null;

    if (role_id) {
      const role = await roleService.getRoleById(role_id);
      if (role) {
        if (!Number(role.is_active) || isDisabledRoleCode(role.role_code)) {
          return res.status(400).json({ status: 0, message: 'This role has been retired' });
        }
        updateData.role_id = role_id;
        updateData.role = role.role_code;
      }
    }
    if (assigned_statuses !== undefined) {
      updateData.assigned_statuses = assigned_statuses ? JSON.stringify(assigned_statuses) : null;
    }

    if (password) {
      updateData.password = await bcrypt.hash(password, 10);
    }

    const nextRoleCode = updateData.role || existing.role;
    if (isDisabledRoleCode(nextRoleCode) && String(updateData.status || '').toLowerCase() === 'active') {
      return res.status(400).json({ status: 0, message: 'Retired roles cannot be reactivated' });
    }
    if (orgAdminBlockedFromSuperAdmin(req, res, existing.role)) return;
    if (orgAdminBlockedFromSuperAdmin(req, res, nextRoleCode)) return;
    if (nextRoleCode === 'collection_executive') {
      try {
        updateData.parent_admin_id = await resolveExecutiveManager(
          nextRoleCode,
          req.body.parent_admin_id !== undefined ? req.body.parent_admin_id : existing.parent_admin_id
        );
      } catch (managerErr) {
        return res.status(400).json({ status: 0, message: managerErr.message });
      }
    }

    await db.update(TABLES.ADMINS, updateData, 'id = ?', [adminId]);
    if (updateData.status !== undefined) {
      invalidateAdminStatusCache(adminId);
      if (String(updateData.status).toLowerCase() !== 'active') {
        await staffSecurity.revokeAllAdminSessions(Number(adminId), 'account_suspended');
      }
    }

    if (customize_permissions !== undefined) {
      if (customize_permissions && permissions && Array.isArray(permissions)) {
        await permissionService.saveAdminPermissions(adminId, permissions);
      } else {
        await permissionService.saveAdminPermissions(adminId, []);
      }
    }

    await clearCache(req.user.id);
    await clearCache(adminId);

    const updatedAdmin = await permissionService.getAdminUserById(adminId);
    res.json({ status: 1, message: 'Admin user updated successfully', data: updatedAdmin });
  } catch (error) {
    console.error('Update admin user error:', error);
    return handleDatabaseError(res, error);
  }
});

router.delete('/users/:id', authenticate, superAdminOnly, async (req, res) => {
  try {
    const adminId = req.params.id;

    if (req.user.id === parseInt(adminId)) {
      return res.status(400).json({ status: 0, message: 'Cannot delete your own account' });
    }

    const existing = await db.select(TABLES.ADMINS, 'role', 'id = ?', [adminId]);
    if (!existing) {
      return res.status(404).json({ status: 0, message: 'Admin user not found' });
    }

    if (existing.role === 'super_admin') {
      if (orgAdminBlockedFromSuperAdmin(req, res, existing.role)) return;
      const superAdminCount = await db.count(TABLES.ADMINS, "role = 'super_admin' AND status = 'active'");
      if (superAdminCount <= 1) {
        return res.status(400).json({ status: 0, message: 'Cannot delete the last super admin' });
      }
    }

    await db.update(TABLES.ADMINS, { status: 'inactive' }, 'id = ?', [adminId]);
    await clearCache(req.user.id);

    res.json({ status: 1, message: 'Admin user deleted successfully' });
  } catch (error) {
    console.error('Delete admin user error:', error);
    res.status(400).json({ status: 0, message: error.message });
  }
});

router.post('/users/:id/reset-password', authenticate, superAdminOnly, async (req, res) => {
  try {
    const { password } = req.body;
    const adminId = req.params.id;

    if (!password) {
      return res.status(400).json({ status: 0, message: 'Password is required' });
    }

    const existing = await db.select(TABLES.ADMINS, 'role', 'id = ?', [adminId]);
    if (!existing) {
      return res.status(404).json({ status: 0, message: 'Admin user not found' });
    }
    if (orgAdminBlockedFromSuperAdmin(req, res, existing.role)) return;

    await roleService.updateAdminPassword(adminId, password);
    await clearCache(req.user.id);

    res.json({ status: 1, message: 'Password reset successfully' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(400).json({ status: 0, message: error.message });
  }
});

// ==========================================
// ROLE CRUD
// ==========================================

router.get('/', authenticate, staffDirectoryRead, cacheMiddleware(300), async (req, res) => {
  try {
    const roles =
      req.query.slim === 'true' || req.query.slim === '1'
        ? await roleService.getAllRolesSlim()
        : await roleService.getAllRoles();
    res.json({ status: 1, message: 'Roles fetched successfully', data: roles });
  } catch (error) {
    console.error('Get roles error:', error);
    res.status(500).json({ status: 0, message: error.message });
  }
});

router.get('/:id', authenticate, staffDirectoryRead, cacheMiddleware(60), async (req, res) => {
  try {
    const role = await roleService.getRoleById(req.params.id);
    res.json({ status: 1, message: 'Role fetched successfully', data: role });
  } catch (error) {
    console.error('Get role error:', error);
    res.status(404).json({ status: 0, message: error.message });
  }
});

router.post('/', authenticate, operatorAdminOnly, async (req, res) => {
  try {
    if (orgAdminBlockedFromSuperAdminRole(req, res, req.body?.role_code)) return;
    const role = await roleService.createRole(req.body);
    await clearCache(req.user.id);
    res.status(201).json({ status: 1, message: 'Role created successfully', data: role });
  } catch (error) {
    console.error('Create role error:', error);
    res.status(400).json({ status: 0, message: error.message });
  }
});

router.put('/:id', authenticate, operatorAdminOnly, async (req, res) => {
  try {
    const existing = await roleService.getRoleById(req.params.id);
    if (orgAdminBlockedFromSuperAdminRole(req, res, existing?.role_code)) return;
    if (orgAdminBlockedFromSuperAdminRole(req, res, req.body?.role_code)) return;
    const role = await roleService.updateRole(req.params.id, req.body);
    await clearCache(req.user.id);
    res.json({ status: 1, message: 'Role updated successfully', data: role });
  } catch (error) {
    console.error('Update role error:', error);
    res.status(400).json({ status: 0, message: error.message });
  }
});

router.delete('/:id', authenticate, operatorAdminOnly, async (req, res) => {
  try {
    const existing = await roleService.getRoleById(req.params.id);
    if (orgAdminBlockedFromSuperAdminRole(req, res, existing?.role_code)) return;
    const result = await roleService.deleteRole(req.params.id);
    await clearCache(req.user.id);
    res.json({ status: 1, message: result.message });
  } catch (error) {
    console.error('Delete role error:', error);
    res.status(400).json({ status: 0, message: error.message });
  }
});

module.exports = router;
