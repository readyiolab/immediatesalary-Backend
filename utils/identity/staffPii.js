const { maskMobile, maskPAN } = require('../common/helpers');

function staffRole(user = {}) {
  return String(user.role_code || user.role || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

function isCreditManager(user) {
  return staffRole(user) === 'credit_manager';
}

function isSuperAdmin(user) {
  const role = staffRole(user);
  return role === 'super_admin' || role === 'org_admin';
}

function hideCustomerMobile(user) {
  // Credit Manager may see full mobile + PAN on application detail.
  // List endpoints still mask via applicationQueryService for all roles.
  return false;
}

function canDownloadMis(user) {
  const role = staffRole(user);
  if (role === 'super_admin' || role === 'org_admin' || role === 'operations_manager' || role === 'admin') return true;
  return false;
}

function canViewCreditReports(user) {
  const role = staffRole(user);
  return (
    role === 'super_admin' ||
    role === 'org_admin' ||
    role === 'operations_manager' ||
    role === 'underwriter' ||
    role === 'admin'
  );
}

function canViewOpsReports(user) {
  const role = staffRole(user);
  return (
    role === 'super_admin' ||
    role === 'org_admin' ||
    role === 'operations_manager' ||
    role === 'underwriter' ||
    role === 'admin'
  );
}

function canFillApplication(user) {
  const role = staffRole(user);
  return (
    role === 'telecaller' ||
    role === 'super_admin' ||
    role === 'org_admin' ||
    role === 'admin'
  );
}

function maskCustomerMobileFields(obj, user) {
  if (!obj || typeof obj !== 'object' || !hideCustomerMobile(user)) return obj;
  const next = Array.isArray(obj) ? obj.map((row) => maskCustomerMobileFields(row, user)) : { ...obj };
  if (Array.isArray(obj)) return next;

  for (const key of Object.keys(next)) {
    const lower = key.toLowerCase();
    if (lower === 'mobile' || lower === 'profile_mobile' || lower === 'login_mobile' || lower === 'customer_mobile') {
      next[key] = maskMobile(next[key]);
    } else if (lower === 'pancard' || lower === 'pan') {
      next[key] = next[key] ? maskPAN(String(next[key])) : next[key];
    } else if (next[key] && typeof next[key] === 'object' && !(next[key] instanceof Date)) {
      next[key] = maskCustomerMobileFields(next[key], user);
    }
  }
  return next;
}

module.exports = {
  staffRole,
  isCreditManager,
  isSuperAdmin,
  hideCustomerMobile,
  canDownloadMis,
  canViewCreditReports,
  canViewOpsReports,
  canFillApplication,
  maskCustomerMobileFields,
};
