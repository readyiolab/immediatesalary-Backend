const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('KYC manual bypass removed', () => {
  const kycRoutes = read('modules/kyc/routes/kycRoutes.js');
  const kycController = read('modules/kyc/controllers/kycController.js');
  const kycService = read('modules/kyc/services/kycService.js');
  const mandateService = read('modules/kyc/services/mandateService.js');
  const adminLoanService = read('modules/admin/services/disbursement/disbursementService.js');
  const assignment = read('modules/admin/services/applications/assignmentService.js');
  const query = read('modules/admin/services/applications/applicationQueryService.js');
  const disbursement = read('modules/admin/services/disbursement/disbursementService.js');

  test('kycRoutes no longer registers blanket bypass stubs; scoped manual bank + mandate routes exist', () => {
    expect(kycRoutes).not.toMatch(/manualVerificationDisabled/);
    expect(kycRoutes).not.toMatch(/manual-approve/);
    expect(kycRoutes).not.toMatch("router.post('/manual'");
    expect(kycRoutes).toMatch("router.post('/digio/bank/verify/:applicationId'");
    expect(kycRoutes).toMatch("router.post('/digio/bank/manual-verify/:applicationId'");
    expect(kycRoutes).toMatch("router.post('/digio/mandate/manual-verify/:applicationId'");
    expect(kycRoutes).toMatch("router.post('/digio/pan/verify/:userId'");
  });

  test('manual-verify mandate route is registered before :applicationId catch-all', () => {
    const manualIdx = kycRoutes.indexOf("router.post('/digio/mandate/manual-verify/:applicationId'");
    const initiateIdx = kycRoutes.indexOf("router.post('/digio/mandate/:applicationId'");
    expect(manualIdx).toBeGreaterThan(-1);
    expect(initiateIdx).toBeGreaterThan(-1);
    expect(manualIdx).toBeLessThan(initiateIdx);
  });

  test('kycController no longer exports old bypass handlers; remark-gated manualVerifyBank + manualVerifyMandate exist', () => {
    expect(kycController).not.toMatch(/exports\.manualKYCVerification/);
    expect(kycController).not.toMatch(/exports\.adminManualVerifyKYC/);
    expect(kycController).not.toMatch(/exports\.adminManualVerifyPan/);
    expect(kycController).not.toMatch(/exports\.manualVerifyBankDetails/);
    expect(kycController).not.toMatch(/exports\.manualVerifyLiveness/);
    expect(kycController).not.toMatch(/exports\.manualApproveMandate/);
    expect(kycController).toMatch(/exports\.verifyBankDetails/);
    expect(kycController).toMatch(/exports\.manualVerifyBank/);
    expect(kycController).toMatch(/exports\.manualVerifyMandate/);
    expect(kycController).toMatch(/verifyPennyDrop/);
  });

  test('kycService no longer implements old bypass writers; remark-gated manualVerifyBank exists', () => {
    expect(kycService).not.toMatch(/async manualKYCVerification/);
    expect(kycService).not.toMatch(/async adminManualVerifyKYC/);
    expect(kycService).not.toMatch(/async adminManualVerifyPan/);
    expect(kycService).not.toMatch(/async manualVerifyBankDetails/);
    expect(kycService).not.toMatch(/KYC_TYPE\.MANUAL/);
    expect(kycService).toMatch(/async verifyPennyDrop/);
    expect(kycService).toMatch(/async manualVerifyBank/);
  });

  test('mandateService implements remark-gated manualVerifyMandate (not old manualApproveMandate)', () => {
    expect(mandateService).not.toMatch(/async manualApproveMandate/);
    expect(mandateService).toMatch(/async manualVerifyMandate/);
    expect(mandateService).toMatch(/mandate_registered_manual/);
  });

  test('admin loan services no longer write is_manual_verified', () => {
    const combined = [adminLoanService, assignment, query, disbursement].join('\n');
    expect(combined).not.toMatch(/async manualVerifyBankDetails/);
    expect(disbursement).toMatch(/is_manual_verified/);
  });
});
