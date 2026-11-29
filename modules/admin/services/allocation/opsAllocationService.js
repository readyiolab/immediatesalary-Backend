const { OPS_OPEN, OPS_ROLE_CODES } = require('../../../loan/services/journey/reportStageMap');
const {
  activeStaffByRole,
  assignOwner,
  autoAssignOwners,
  assignNextOwnerIfUnassigned,
  listUnassigned,
} = require('./allocationHelper');

const OPS_OPEN_STATUSES = OPS_OPEN;

async function activeOpsManagers() {
  return activeStaffByRole({
    roleCodes: OPS_ROLE_CODES,
    ownerColumn: 'ops_assigned_to',
    openStatuses: OPS_OPEN_STATUSES,
  });
}

async function assignOpsManager(applicationId, adminId, assignedBy) {
  return assignOwner({
    applicationId,
    adminId,
    assignedBy,
    ownerColumn: 'ops_assigned_to',
    ownerAtColumn: 'ops_assigned_at',
    actionType: 'ASSIGN_OPS_MANAGER',
    stage: 'operations',
    roleLabel: 'Operations Manager',
  });
}

async function autoAssignOpsManagers(assignedBy = 0) {
  return autoAssignOwners({
    assignedBy,
    roleCodes: OPS_ROLE_CODES,
    ownerColumn: 'ops_assigned_to',
    ownerAtColumn: 'ops_assigned_at',
    openStatuses: OPS_OPEN_STATUSES,
    actionType: 'ASSIGN_OPS_MANAGER',
    stage: 'operations',
    roleLabel: 'operations managers',
  });
}

async function assignOpsManagerIfUnassigned(applicationId, assignedBy = 0) {
  return assignNextOwnerIfUnassigned({
    applicationId,
    assignedBy,
    roleCodes: OPS_ROLE_CODES,
    ownerColumn: 'ops_assigned_to',
    ownerAtColumn: 'ops_assigned_at',
    openStatuses: OPS_OPEN_STATUSES,
    actionType: 'ASSIGN_OPS_MANAGER',
    stage: 'operations',
    roleLabel: 'Operations Manager',
  });
}

async function listUnassignedOpsLeads(filters = {}) {
  return listUnassigned({
    ownerColumn: 'ops_assigned_to',
    openStatuses: OPS_OPEN_STATUSES,
    filters,
  });
}

async function assertOpsAccess(applicationId, staff) {
  const db = require('../../../../config/database');
  const TABLES = require('../../../../config/tables');
  const role = String(staff?.role_code || staff?.role || '').toLowerCase();
  if (role !== 'operations_manager' && role !== 'operations') return true;
  const app = await db.select(TABLES.LOAN_APPLICATIONS, 'id, ops_assigned_to', 'id = ?', [applicationId]);
  if (!app) throw new Error('Application not found');
  if (Number(app.ops_assigned_to) !== Number(staff.id)) {
    const err = new Error('This lead is not assigned to you');
    err.statusCode = 403;
    throw err;
  }
  return true;
}

module.exports = {
  OPS_OPEN_STATUSES,
  activeOpsManagers,
  assignOpsManager,
  autoAssignOpsManagers,
  assignOpsManagerIfUnassigned,
  listUnassignedOpsLeads,
  assertOpsAccess,
};
