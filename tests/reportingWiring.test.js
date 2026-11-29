const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('reporting workflow wiring', () => {
  test('stage events hook status audit and assignment services', () => {
    const audit = read('modules/loan/services/journey/statusAuditService.js');
    expect(audit).toMatch(/stageEventService/);
    expect(audit).toMatch(/recordFromStatusChange/);

    const assign = read('modules/admin/services/applications/assignmentService.js');
    expect(assign).toMatch(/balancedDistribute/);
    expect(assign).toMatch(/TELECALLER_INACTIVE_HOURS/);
    expect(assign).toMatch(/already assigned to this Telecaller/);
    expect(assign).toMatch(/isTelecallerAssignable/);
    expect(assign).toMatch(/Status is not telecaller-assignable/);

    const credit = read('modules/admin/services/allocation/creditAllocationService.js');
    expect(credit).toMatch(/listUnassignedCreditLeads/);
    expect(credit).toMatch(/assignCreditManagersBatch/);
  });

  test('routes expose role reports and journey pipeline', () => {
    const routes = read('modules/admin/routes/adminRoutes.js');
    for (const pathName of [
      '/reports/telecallers',
      '/reports/underwriters',
      '/reports/operations',
      '/reports/management-funnel',
      '/applications/:applicationId/journey-pipeline',
      '/applications/auto-assign-underwriter',
      '/applications/auto-assign-ops',
    ]) {
      expect(routes).toContain(pathName);
    }
  });

  test('canViewOpsReports allows super-admin, operations_manager, and underwriter', () => {
    const pii = require('../utils/identity/staffPii');
    expect(pii.canViewOpsReports({ role_code: 'super_admin' })).toBe(true);
    expect(pii.canViewOpsReports({ role_code: 'operations_manager' })).toBe(true);
    expect(pii.canViewOpsReports({ role_code: 'underwriter' })).toBe(true);
    expect(pii.canViewOpsReports({ role_code: 'credit_manager' })).toBe(false);
    expect(pii.canViewCreditReports({ role: 'super_admin' })).toBe(true);
    expect(pii.canViewCreditReports({ role_code: 'operations_manager' })).toBe(true);
    expect(pii.canViewCreditReports({ role_code: 'underwriter' })).toBe(true);
    expect(pii.hideCustomerMobile({ role_code: 'credit_manager' })).toBe(false);
  });

  test('unassigned panels use role-specific owner fields', () => {
    const panel = read('../frontend/src/components/admin/reports/UnassignedLeadsPanel.jsx');
    expect(panel).toMatch(/ownerField/);
    expect(read('../frontend/src/pages/admin/TelecallerReportPage.jsx')).toMatch(/ownerField="telecaller_name"/);
    expect(read('../frontend/src/pages/admin/CreditManagerReportPage.jsx')).toMatch(/ownerField="credit_manager_name"/);
    expect(read('../frontend/src/pages/admin/UnderwriterReportPage.jsx')).toMatch(/ownerField="underwriter_name"/);
    expect(read('../frontend/src/pages/admin/OperationsReportPage.jsx')).toMatch(/ownerField="ops_name"/);
  });
});
