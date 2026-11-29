const { errorResponse, serverError } = require('../utils/common/helpers');
const { permissionService } = require('../modules/admin/services/roles/permissionService');
const { isOperatorAdmin } = require('../utils/auth/adminRequestContext');

const ACTIONS = {
  view: 'can_view',
  create: 'can_create',
  edit: 'can_edit',
  delete: 'can_delete',
};

function requirePermission(code, action = 'view') {
  const column = ACTIONS[action];
  return async (req, res, next) => {
    try {
      const role = req.user?.role_code || req.user?.role;
      if (isOperatorAdmin(role)) {
        const staffOrRoleWrite = action !== 'view' && (code === 'admin.roles' || code === 'admin.users');
        if (staffOrRoleWrite) {
          return errorResponse(res, 'Forbidden', 403);
        }
        return next();
      }
      const adminId = req.user?.id;
      if (!adminId || !column) return errorResponse(res, 'Forbidden', 403);
      const result = await permissionService.getEffectivePermissionsForAdmin(adminId, req.user?.roleId);
      const row = (result.permissions || []).find((item) => item.permission_code === code);
      if (!row || !Number(row[column])) return errorResponse(res, 'Forbidden', 403);
      return next();
    } catch (error) {
      return serverError(res, error);
    }
  };
}

module.exports = { requirePermission };
