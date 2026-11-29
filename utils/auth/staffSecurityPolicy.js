const REQUIRED_ROLE_CODES = new Set([
  'super_admin', 'org_admin', 'admin', 'credit_manager', 'underwriter', 'approver',
  'operations', 'operations_manager', 'collection_manager', 'collection_executive',
  'telecaller',
]);
const DISABLED_ROLE_CODES = new Set([
  'dsa', 'sales_manager', 'branch_manager', 'relationship_manager', 'dsa_partner',
]);
const PRIVILEGED_ROLES = new Set(['super_admin', 'org_admin']);

function maskAccount(value) {
  const raw = String(value || '').trim();
  if (!raw) return 'unknown';
  if (raw.includes('@')) {
    const [name, domain] = raw.split('@');
    return `${name.slice(0, 1)}***@${domain}`;
  }
  if (raw.length <= 2) return '***';
  return `${raw.slice(0, 2)}***`;
}

function decideLoginStep(policy, twoFactorEnabled, now = new Date()) {
  const enrolled = Number(twoFactorEnabled) === 1;
  if (enrolled) return 'challenge';
  if (!policy || policy.enforcement !== 'required') return 'session';
  const grace = policy.grace_until ? new Date(policy.grace_until) : null;
  if (grace && now.getTime() <= grace.getTime()) return 'enroll';
  return 'enroll';
}

function assertPolicyChange(actorRole, targetRole, nextEnforcement) {
  const actor = String(actorRole || '').toLowerCase();
  const target = String(targetRole || '').toLowerCase();
  if (actor !== 'super_admin') {
    const err = new Error('Only a super admin can change 2FA policy');
    err.status = 403;
    throw err;
  }
  if (PRIVILEGED_ROLES.has(target) && nextEnforcement === 'optional') {
    const err = new Error('Privileged roles must keep mandatory 2FA');
    err.status = 400;
    throw err;
  }
  if (actor === target && nextEnforcement === 'optional') {
    const err = new Error('You cannot weaken 2FA for your own role');
    err.status = 400;
    throw err;
  }
}

module.exports = {
  REQUIRED_ROLE_CODES,
  DISABLED_ROLE_CODES,
  PRIVILEGED_ROLES,
  maskAccount,
  decideLoginStep,
  assertPolicyChange,
};
