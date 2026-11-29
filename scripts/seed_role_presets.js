/**
 * Idempotent seed of built-in role module permissions + status access + display names.
 * Safe to run on production (does not touch admins or customer data).
 */
const db = require('../config/database');
const TABLES = require('../config/tables');
const {
  getAllWorkflowPresets,
  getSeedPayloadForRole,
} = require('../config/workflowRolePresets');

async function ensureRoleRow(connection, preset) {
  const isSelectable = preset.selectable !== false;
  const [existing] = await connection.query(
    'SELECT id, role_name, description FROM tbl_roles WHERE role_code = ? LIMIT 1',
    [preset.role_code]
  );
  if (existing.length) {
    // Legacy non-selectable roles stay in DB for existing users but are inactive for new assignment
    await connection.query(
      `UPDATE tbl_roles
       SET role_name = ?, description = ?, is_active = ?
       WHERE role_code = ?`,
      [preset.display_name, preset.summary, isSelectable ? 1 : 0, preset.role_code]
    );
    return existing[0].id;
  }
  const [result] = await connection.query(
    `INSERT INTO tbl_roles (role_code, role_name, description, is_active)
     VALUES (?, ?, ?, ?)`,
    [preset.role_code, preset.display_name, preset.summary, isSelectable ? 1 : 0]
  );
  return result.insertId;
}

async function replaceRolePermissions(connection, roleId, permissions) {
  await connection.query('DELETE FROM tbl_role_permissions WHERE role_id = ?', [roleId]);
  for (const p of permissions) {
    await connection.query(
      `INSERT INTO tbl_role_permissions
        (role_id, permission_code, can_view, can_create, can_edit, can_delete)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        roleId,
        p.permission_code,
        p.can_view ? 1 : 0,
        p.can_create ? 1 : 0,
        p.can_edit ? 1 : 0,
        p.can_delete ? 1 : 0,
      ]
    );
  }
}

async function replaceRoleStatusAccess(connection, roleId, statusAccess) {
  if (!statusAccess || !statusAccess.length) return;
  await connection.query('DELETE FROM tbl_role_status_access WHERE role_id = ?', [roleId]);
  for (const s of statusAccess) {
    await connection.query(
      `INSERT INTO tbl_role_status_access
        (role_id, status_code, can_view, can_update)
       VALUES (?, ?, ?, ?)`,
      [roleId, s.status_code, s.can_view ? 1 : 0, s.can_update ? 1 : 0]
    );
  }
}

async function seedRolePresets(connection = null) {
  const ownConnection = !connection;
  if (ownConnection) {
    connection = await db.pool.getConnection();
  }

  console.log('🔐 Seeding built-in role permissions & workflow access...');
  try {
    if (ownConnection) await connection.beginTransaction();

    for (const preset of getAllWorkflowPresets()) {
      const payload = getSeedPayloadForRole(preset.role_code);
      if (!payload) continue;

      const roleId = await ensureRoleRow(connection, preset);
      await replaceRolePermissions(connection, roleId, payload.permissions);
      await replaceRoleStatusAccess(connection, roleId, payload.status_access);
      console.log(`   ✓ ${preset.role_code} (${payload.permissions.length} perms, ${payload.status_access.length} statuses)`);
    }

    if (ownConnection) await connection.commit();
    console.log('✅ Role presets seeded.');
  } catch (err) {
    if (ownConnection) await connection.rollback();
    console.error('❌ Role preset seed failed:', err.message);
    throw err;
  } finally {
    if (ownConnection) connection.release();
  }
}

if (require.main === module) {
  seedRolePresets()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}

module.exports = { seedRolePresets };
