const db = require('../../../../config/database');
const moment = require('moment');
const { getWorkflowMetadata } = require('../../../../config/workflowRolePresets');
const { DISABLED_ROLE_CODES } = require('../../../../utils/auth/staffSecurityPolicy');

// ==========================================
// CONSTANTS
// ==========================================
const TABLES = require('../../../../config/tables');

function attachWorkflowMeta(role) {
    if (!role) return role;
    role.workflow = getWorkflowMetadata(role.role_code);
    return role;
}

// ==========================================
// ROLE SERVICE
// ==========================================

class RoleService {
    // ==========================================
    // ROLE CRUD
    // ==========================================

    /**
     * Get all roles
     */
    async getAllRolesSlim() {
        const disabledRoleCodes = Array.from(DISABLED_ROLE_CODES);
        const disabledRolePlaceholders = disabledRoleCodes.map(() => '?').join(',');
        const roles = await db.selectAll(
            TABLES.ROLES,
            'id, role_code, role_name, description, is_active',
            `is_active = 1 AND role_code NOT IN (${disabledRolePlaceholders})`,
            disabledRoleCodes,
            'ORDER BY id ASC'
        );
        return roles.map(attachWorkflowMeta);
    }

    async getAllRoles() {
        const roles = await this.getAllRolesSlim();
        if (!roles.length) return roles;

        const roleIds = roles.map((r) => r.id);
        const placeholders = roleIds.map(() => '?').join(',');

        const [permissions, statusAccess] = await Promise.all([
            db.queryAll(
                `SELECT * FROM ${TABLES.ROLE_PERMISSIONS} WHERE role_id IN (${placeholders})`,
                roleIds
            ),
            db.queryAll(
                `SELECT * FROM ${TABLES.ROLE_STATUS_ACCESS} WHERE role_id IN (${placeholders})`,
                roleIds
            )
        ]);

        const permissionsByRole = {};
        const statusByRole = {};
        for (const perm of permissions) {
            if (!permissionsByRole[perm.role_id]) permissionsByRole[perm.role_id] = [];
            permissionsByRole[perm.role_id].push(perm);
        }
        for (const access of statusAccess) {
            if (!statusByRole[access.role_id]) statusByRole[access.role_id] = [];
            statusByRole[access.role_id].push(access);
        }

        for (const role of roles) {
            role.permissions = permissionsByRole[role.id] || [];
            role.status_access = statusByRole[role.id] || [];
            attachWorkflowMeta(role);
        }

        return roles;
    }

    /**
     * Get role by ID
     */
    async getRoleById(roleId) {
        const role = await db.select(TABLES.ROLES, 'id, role_code, role_name, description, is_active', 'id = ?', [roleId]);

        if (!role) {
            throw new Error('Role not found');
        }

        const [permissions, status_access] = await Promise.all([
            db.selectAll(TABLES.ROLE_PERMISSIONS, '*', 'role_id = ?', [roleId]),
            db.selectAll(TABLES.ROLE_STATUS_ACCESS, '*', 'role_id = ?', [roleId]),
        ]);

        role.permissions = permissions;
        role.status_access = status_access;

        return attachWorkflowMeta(role);
    }

    /**
     * Get role by code
     */
    async getRoleByCode(roleCode) {
        const role = await db.select(TABLES.ROLES, 'id, role_code, role_name, description, is_active', 'role_code = ?', [roleCode]);
        return role;
    }

    /**
     * Create a new role
     */
    async createRole(roleData) {
        let { role_code, role_name, description, permissions, status_access } = roleData;

        // Auto-generate or sanitize role_code
        if (!role_code || /^\d+$/.test(role_code)) {
            // Slugify the role name
            role_code = role_name.toLowerCase().trim().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
        } else {
            // slugify the provided role code
            role_code = role_code.toLowerCase().trim().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
        }

        if (DISABLED_ROLE_CODES.has(role_code)) {
            throw new Error(`Role code '${role_code}' has been retired`);
        }

        // Check if role code already exists
        const existing = await this.getRoleByCode(role_code);
        if (existing) {
            throw new Error(`Role code '${role_code}' already exists`);
        }

        // 1. Insert role
        const result = await db.insert(TABLES.ROLES, {
            role_code,
            role_name,
            description: description || null,
            is_active: 1
        });

        const roleId = result.insertId;

        // 2. Insert permissions if provided (e.g., ['loans', 'collections', 'users'])
        if (permissions && Array.isArray(permissions)) {
            for (const perm of permissions) {
                if (typeof perm === 'string') {
                    await db.insert(TABLES.ROLE_PERMISSIONS, {
                        role_id: roleId,
                        permission_code: perm,
                        can_view: 1,
                        can_edit: 1,
                        can_create: 1,
                        can_delete: 1,
                    });
                } else {
                    await db.insert(TABLES.ROLE_PERMISSIONS, {
                        role_id: roleId,
                        permission_code: perm.permission_code,
                        can_view: perm.can_view ? 1 : 0,
                        can_edit: perm.can_edit ? 1 : 0,
                        can_create: perm.can_create ? 1 : 0,
                        can_delete: perm.can_delete ? 1 : 0,
                    });
                }
            }
        }

        // 3. Insert status access if provided (e.g., ['pending', 'approved', 'disbursed'])
        if (status_access && Array.isArray(status_access)) {
            for (const access of status_access) {
                const sCode = typeof access === 'string' ? access : access.status_code;
                await db.insert(TABLES.ROLE_STATUS_ACCESS, {
                    role_id: roleId,
                    status_code: sCode,
                    can_view: 1,
                    can_update: 1,
                    next_statuses: access.next_statuses ? JSON.stringify(access.next_statuses) : '*'
                });
            }
        }

        return this.getRoleById(roleId);
    }

    /**
     * Update a role
     */
    async updateRole(roleId, roleData) {
        const role = await this.getRoleById(roleId);
        if (!role) {
            throw new Error('Role not found');
        }
        if (DISABLED_ROLE_CODES.has(String(role.role_code || '').toLowerCase())) {
            throw new Error('This role has been retired');
        }

        const BUILTIN = new Set([
            'super_admin', 'telecaller', 'credit_manager', 'underwriter',
            'operations', 'operations_manager', 'collection_manager', 'collection_executive', 'org_admin',
        ]);

        // Prevent updating super_admin role code
        if (role.role_code === 'super_admin' && roleData.role_code && roleData.role_code !== 'super_admin') {
            throw new Error('Cannot change super_admin role code');
        }

        // Built-in workflow roles: keep role_code stable
        if (BUILTIN.has(role.role_code) && roleData.role_code && roleData.role_code !== role.role_code) {
            throw new Error(`Cannot change built-in role code '${role.role_code}'`);
        }

        const { role_name, description, permissions, status_access } = roleData;

        // Update role
        await db.update(TABLES.ROLES, {
            role_name: role_name || role.role_name,
            description: description !== undefined ? description : role.description,
            updated_at: moment().format('YYYY-MM-DD HH:mm:ss')
        }, 'id = ?', [roleId]);

        // Update permissions if provided
        if (permissions && Array.isArray(permissions)) {
            // Delete existing permissions
            await db.delete(TABLES.ROLE_PERMISSIONS, 'role_id = ?', [roleId]);

            // Insert new permissions
            for (const perm of permissions) {
                await db.insert(TABLES.ROLE_PERMISSIONS, {
                    role_id: roleId,
                    permission_code: perm.permission_code,
                    can_view: perm.can_view ? 1 : 0,
                    can_edit: perm.can_edit ? 1 : 0,
                    can_create: perm.can_create ? 1 : 0,
                    can_delete: perm.can_delete ? 1 : 0
                });
            }
        }

        // Update status access if provided
        if (status_access && Array.isArray(status_access)) {
            // Delete existing access
            await db.delete(TABLES.ROLE_STATUS_ACCESS, 'role_id = ?', [roleId]);

            // Insert new access
            for (const access of status_access) {
                await db.insert(TABLES.ROLE_STATUS_ACCESS, {
                    role_id: roleId,
                    status_code: access.status_code,
                    can_view: access.can_view ? 1 : 0,
                    can_update: access.can_update ? 1 : 0,
                    next_statuses: access.next_statuses ? JSON.stringify(access.next_statuses) : null
                });
            }
        }

        return this.getRoleById(roleId);
    }

    /**
     * Delete a role (soft delete)
     */
    async deleteRole(roleId) {
        const role = await this.getRoleById(roleId);
        if (!role) {
            throw new Error('Role not found');
        }

        // Prevent deleting super_admin
        if (role.role_code === 'super_admin') {
            throw new Error('Cannot delete super_admin role');
        }

        // Check if any admins are using this role
        const adminsWithRole = await db.count(TABLES.ADMINS, 'role_id = ?', [roleId]);
        if (adminsWithRole > 0) {
            throw new Error(`Cannot delete role. ${adminsWithRole} admin(s) are assigned to this role.`);
        }

        // Soft delete
        await db.update(TABLES.ROLES, {
            is_active: 0,
            updated_at: moment().format('YYYY-MM-DD HH:mm:ss')
        }, 'id = ?', [roleId]);

        return { message: 'Role deleted successfully' };
    }

    /**
     * Update admin password
     */
    async updateAdminPassword(adminId, newPassword) {
        const admin = await db.select(TABLES.ADMINS, 'id', 'id = ?', [adminId]);
        if (!admin) {
            throw new Error('Admin not found');
        }

        const bcrypt = require('bcryptjs');
        const hashedPassword = await bcrypt.hash(newPassword, 10);

        await db.update(TABLES.ADMINS, {
            password: hashedPassword,
            updated_at: moment().format('YYYY-MM-DD HH:mm:ss')
        }, 'id = ?', [adminId]);

        return { message: 'Password updated successfully' };
    }

    // ==========================================
    // PERMISSION HELPERS
    // ==========================================

    /**
     * Check if role has permission
     */
    async hasPermission(roleId, permissionCode, action = 'can_view') {
        const permission = await db.select(
            TABLES.ROLE_PERMISSIONS,
            action,
            'role_id = ? AND permission_code = ?',
            [roleId, permissionCode]
        );

        return permission && permission[action] === 1;
    }

    /**
     * Check if role can access status
     */
    async canAccessStatus(roleId, statusCode, action = 'can_view') {
        const access = await db.select(
            TABLES.ROLE_STATUS_ACCESS,
            '*',
            'role_id = ? AND status_code = ?',
            [roleId, statusCode]
        );

        if (!access) return false;
        return access[action] === 1;
    }

    /**
     * Get allowed next statuses for a role
     */
    async getNextStatuses(roleId, currentStatus) {
        const access = await db.select(
            TABLES.ROLE_STATUS_ACCESS,
            'next_statuses',
            'role_id = ? AND status_code = ?',
            [roleId, currentStatus]
        );

        if (!access || !access.next_statuses) return [];

        try {
            return typeof access.next_statuses === 'string'
                ? JSON.parse(access.next_statuses)
                : access.next_statuses;
        } catch {
            return [];
        }
    }

    // ==========================================
    // STATUS MANAGEMENT
    // ==========================================

    /**
     * Get all application statuses
     */
    async getAllStatuses() {
        return db.selectAll(
            TABLES.APPLICATION_STATUSES,
            'id, status_code, customer_display_name, admin_display_name, status_order, color_code, is_active',
            'is_active = 1',
            [],
            'ORDER BY status_order ASC'
        );
    }

    /**
     * Get statuses accessible by a role
     */
    async getStatusesForRole(roleId) {
        const query = `
      SELECT s.*, rsa.can_view, rsa.can_update, rsa.next_statuses
      FROM ${TABLES.APPLICATION_STATUSES} s
      LEFT JOIN ${TABLES.ROLE_STATUS_ACCESS} rsa ON s.status_code = rsa.status_code AND rsa.role_id = ?
      WHERE s.is_active = 1
      ORDER BY s.status_order ASC
    `;

        return db.queryAll(query, [roleId]);
    }
}

module.exports = new RoleService();
