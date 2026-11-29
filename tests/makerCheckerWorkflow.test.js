const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('unique identifiers and maker-checker workflow', () => {
  test('customer identity uses global LM and LAN formats', () => {
    const identity = read('utils/identity/customerIdentity.js');
    expect(identity).toMatch(/return `LM\$\{padSeq\(seq\)\}`/);
    expect(identity).toMatch(/return `LAN\$\{padSeq\(seq\)\}`/);
    expect(identity).toMatch(/nextSequence\('lead_id'\)/);
    expect(identity).toMatch(/nextSequence\('loan_account_number'\)/);
  });

  test('loan service no longer rewrites application number from location', () => {
    const service = read('modules/loan/services/application/loanService.js');
    expect(service).not.toMatch(/generateLocationBasedAppNumber/);
    expect(service).toMatch(/Keep application_number immutable/);
  });

  test('workflow routes expose CAM and maker-checker actions', () => {
    const routes = read('modules/admin/routes/adminRoutes.js');
    expect(routes).toContain('/applications/:applicationId/cam');
    expect(routes).toContain('/applications/:applicationId/submit-to-underwriter');
    expect(routes).toContain('/applications/:applicationId/return-to-credit-manager');
    expect(routes).toContain('/applications/:applicationId/underwriter-approve');
    expect(routes).toContain('/applications/:applicationId/workflow-history');
  });

  test('workflow services persist CAM and append review rounds', () => {
    const workflow = read('modules/admin/services/workflow/workflowReviewService.js');
    const cam = read('modules/admin/services/cam/camService.js');
    expect(workflow).toMatch(/APPLICATION_REVIEW_ROUNDS/);
    expect(workflow).toMatch(/returned_to_credit_manager/);
    expect(workflow).toMatch(/underwriter_approved/);
    expect(cam).toMatch(/APPLICATION_CAM_VERSIONS/);
    expect(cam).toMatch(/last_submitted_version_id/);
  });

  test('frontend exposes CAM tab and workflow history API', () => {
    const appDetail = read('../frontend/src/components/admin/application-details/ApplicationDetailContent.jsx');
    const historyTab = read('../frontend/src/components/admin/application-details/tabs/HistoryTab.jsx');
    const api = read('../frontend/src/lib/api/admin.js');
    expect(appDetail).toMatch(/CamTab/);
    expect(appDetail).toMatch(/activeTab === 'cam'/);
    expect(historyTab).toMatch(/Maker-checker trail/);
    expect(api).toMatch(/getApplicationCam/);
    expect(api).toMatch(/submitApplicationToUnderwriter/);
    expect(api).toMatch(/getApplicationWorkflowHistory/);
  });
});
