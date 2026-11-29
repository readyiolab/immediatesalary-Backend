const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Loan Book MIS wiring', () => {
  test('index.js mounts MIS routes under /api/v1/admin/mis before the 404 handler', () => {
    const index = read('index.js');
    expect(index).toMatch(/require\('\.\/modules\/mis\/routes\/misRoutes'\)/);
    const mountAt = index.indexOf('app.use(`${API_VERSION}/admin/mis`, misRoutes)');
    expect(mountAt).toBeGreaterThan(-1);
    const notFoundAt = index.search(/Route not found|404/);
    if (notFoundAt > -1) expect(mountAt).toBeLessThan(notFoundAt);
  });

  test('routes are admin-authenticated, role-gated and declared before :loanId', () => {
    const routes = read('modules/mis/routes/misRoutes.js');
    expect(routes).toMatch(/router\.use\(verifyAdminToken\)/);
    expect(routes).toMatch(/router\.use\(requireMisAccess\)/);
    expect(routes).toMatch(/canDownloadMis/);
    expect(routes).toMatch(/resolveAdminRoleCode/);
    const detailAt = routes.indexOf("'/loan-book/:loanId'");
    for (const p of ['/loan-book/summary', '/loan-book/dpd-summary', '/loan-book/monthly', '/loan-book/export']) {
      const at = routes.indexOf(`'${p}'`);
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(detailAt);
    }
    expect(routes).toMatch(/'\/loans\/:loanId\/lender-loan-number',\s*requireLenderNumberEditor/);
    expect(routes).toMatch(/'\/loans\/lender-loan-numbers\/bulk',\s*requireLenderNumberEditor/);
    expect(routes).not.toMatch(/'\/loan-book\/export',[^\n]*cacheMiddleware/);
  });

  test('disbursement snapshots loan cycle and contract amount', () => {
    const disb = read('modules/admin/services/disbursement/disbursementService.js');
    expect(disb).toMatch(/snapshotLoanBookFields\(applicationId\)/);
  });

  test('migration adds Loan Book columns idempotently', () => {
    const sql = read('migrations/155_loan_book_mis.sql');
    for (const c of ['lender_loan_number', 'loan_cycle', 'contract_repayment_amount']) {
      expect(sql).toContain(c);
    }
    expect(sql).toMatch(/information_schema/i);
  });

  test('canDownloadMis allows MIS roles only', () => {
    const { canDownloadMis } = require('../utils/identity/staffPii');
    expect(canDownloadMis({ role: 'super_admin' })).toBe(true);
    expect(canDownloadMis({ role: 'operations_manager' })).toBe(true);
    expect(canDownloadMis({ role: 'telecaller' })).toBe(false);
  });
});
