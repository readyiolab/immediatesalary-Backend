const { UNDERWRITER_OPEN } = require('../../../loan/services/journey/reportStageMap');
const {
  activeStaffByRole,
  assignOwner,
  autoAssignOwners,
  assignNextOwnerIfUnassigned,
  listUnassigned,
} = require('./allocationHelper');

const UNDERWRITER_OPEN_STATUSES = UNDERWRITER_OPEN;

async function activeUnderwriters() {
  return activeStaffByRole({
    roleCodes: 'underwriter',
    ownerColumn: 'underwriter_assigned_to',
    openStatuses: UNDERWRITER_OPEN_STATUSES,
  });
}

async function assignUnderwriter(applicationId, adminId, assignedBy) {
  return assignOwner({
    applicationId,
    adminId,
    assignedBy,
    ownerColumn: 'underwriter_assigned_to',
    ownerAtColumn: 'underwriter_assigned_at',
    actionType: 'ASSIGN_UNDERWRITER',
    stage: 'underwriter',
    roleLabel: 'Underwriter',
  });
}

async function autoAssignUnderwriters(assignedBy = 0) {
  return autoAssignOwners({
    assignedBy,
    roleCodes: 'underwriter',
    ownerColumn: 'underwriter_assigned_to',
    ownerAtColumn: 'underwriter_assigned_at',
    openStatuses: UNDERWRITER_OPEN_STATUSES,
    actionType: 'ASSIGN_UNDERWRITER',
    stage: 'underwriter',
    roleLabel: 'underwriters',
  });
}

async function assignUnderwriterIfUnassigned(applicationId, assignedBy = 0) {
  return assignNextOwnerIfUnassigned({
    applicationId,
    assignedBy,
    roleCodes: 'underwriter',
    ownerColumn: 'underwriter_assigned_to',
    ownerAtColumn: 'underwriter_assigned_at',
    openStatuses: UNDERWRITER_OPEN_STATUSES,
    actionType: 'ASSIGN_UNDERWRITER',
    stage: 'underwriter',
    roleLabel: 'Underwriter',
  });
}

async function listUnassignedUnderwriterLeads(filters = {}) {
  return listUnassigned({
    ownerColumn: 'underwriter_assigned_to',
    openStatuses: UNDERWRITER_OPEN_STATUSES,
    filters,
  });
}

async function assertUnderwriterAccess(applicationId, staff) {
  const db = require('../../../../config/database');
  const TABLES = require('../../../../config/tables');
  const role = String(staff?.role_code || staff?.role || '').toLowerCase();
  if (role !== 'underwriter') return true;
  const app = await db.select(TABLES.LOAN_APPLICATIONS, 'id, underwriter_assigned_to', 'id = ?', [applicationId]);
  if (!app) throw new Error('Application not found');
  if (Number(app.underwriter_assigned_to) !== Number(staff.id)) {
    const err = new Error('This lead is not assigned to you');
    err.statusCode = 403;
    throw err;
  }
  return true;
}

module.exports = {
  UNDERWRITER_OPEN_STATUSES,
  activeUnderwriters,
  assignUnderwriter,
  autoAssignUnderwriters,
  assignUnderwriterIfUnassigned,
  listUnassignedUnderwriterLeads,
  assertUnderwriterAccess,
};
