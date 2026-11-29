const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function exportedHandlerNames(src) {
  return [...src.matchAll(/^exports\.([A-Za-z0-9_]+) = /gm)].map((m) => m[1]);
}

function serviceMethodNames(src) {
  return [...src.matchAll(/^\s+(?:async )?([A-Za-z0-9_]+)\(/gm)].map((m) => m[1]);
}

describe('admin domain services (no mixin facade)', () => {
  const query = read('modules/admin/services/applications/applicationQueryService.js');
  const disbursement = read('modules/admin/services/disbursement/disbursementService.js');
  const assignment = read('modules/admin/services/applications/assignmentService.js');
  const cache = read('modules/admin/services/applications/applicationCache.js');
  const shared = read('modules/admin/controllers/adminControllerShared.js');

  test('controllers import domain services, not adminService facade', () => {
    expect(shared).not.toMatch(/require\(['"].*\/adminService['"]\)/);
    expect(shared).toMatch(/applicationQueryService/);
    expect(shared).toMatch(/disbursementService/);
    expect(shared).toMatch(/assignmentService/);
    expect(fs.existsSync(path.join(root, 'modules/admin/services/adminService.js'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'modules/admin/services/subservices'))).toBe(false);
  });

  test('query, assignment, and disbursement keep production method names', () => {
    const queryMethods = serviceMethodNames(query);
    const disbMethods = serviceMethodNames(disbursement);
    const assignMethods = serviceMethodNames(assignment);
    for (const name of [
      'getLoanApplicationDetails',
      'getAllLoanApplications',
      'getApplicationByToken',
      'updateLoanApplicationStatus',
    ]) {
      expect(queryMethods).toContain(name);
    }
    for (const name of [
      'prepareDisbursement',
      'confirmDisbursement',
      'initiateDisbursement',
      'updateUPIId',
    ]) {
      expect(disbMethods).toContain(name);
    }
    expect(assignMethods).toContain('autoAssignApplications');
    expect(cache).toMatch(/function clearApplicationDetailCache/);
  });
});

describe('adminController facade', () => {
  const facade = read('modules/admin/controllers/adminController.js');
  const auth = read('modules/admin/controllers/adminAuthController.js');
  const application = read('modules/admin/controllers/adminApplicationController.js');
  const finance = read('modules/admin/controllers/adminFinanceController.js');
  const ops = read('modules/admin/controllers/adminOpsController.js');
  const credit = read('modules/admin/controllers/adminCreditOpsController.js');

  test('facade Object.assigns all sub-controllers', () => {
    expect(facade).toMatch(/require\('\.\/adminAuthController'\)/);
    expect(facade).toMatch(/require\('\.\/adminApplicationController'\)/);
    expect(facade).toMatch(/require\('\.\/adminFinanceController'\)/);
    expect(facade).toMatch(/require\('\.\/adminOpsController'\)/);
    expect(facade).toMatch(/require\('\.\/adminCreditOpsController'\)/);
    expect(facade).toMatch(/Object\.assign/);
  });

  test('sub-controllers export the handlers routes depend on', () => {
    const names = [
      ...exportedHandlerNames(auth),
      ...exportedHandlerNames(application),
      ...exportedHandlerNames(finance),
      ...exportedHandlerNames(ops),
      ...exportedHandlerNames(credit),
    ];
    for (const name of [
      'adminLoginWithPassword',
      'getAllLoanApplications',
      'getLoanApplicationDetails',
      'initiateDisbursement',
      'verifyBankDetails',
      'exportMIS',
      'getAllRepayments',
      'logCall',
      'assignCreditManager',
      'getTelecallerReport',
      'getUnderwriterReport',
      'getOperationsReport',
      'getManagementFunnel',
      'getJourneyPipeline',
      'verifyCustomerReference',
    ]) {
      expect(names).toContain(name);
    }
    expect(names).not.toContain('adminManualVerifyKYC');
    expect(names).not.toContain('manualVerifyBankDetails');
  });
});
