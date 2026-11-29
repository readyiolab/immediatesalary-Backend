const fs = require('fs');
const path = require('path');
const { NOC_DELAY_DAYS, buildNocUrl } = require('../modules/loan/services/closure/nocScheduleService');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Account 360 hub', () => {
  test('migration adds part payments and NOC schedule columns', () => {
    const migration = read('migrations/100_part_payments_noc_schedule.sql');
    expect(migration).toMatch(/tbl_part_payments/);
    expect(migration).toMatch(/noc_status/);
    expect(migration).toMatch(/noc_eligible_at/);
    expect(migration).toMatch(/noc_issued_at/);
  });

  test('admin routes expose account 360 endpoints', () => {
    const routes = read('modules/admin/routes/adminRoutes.js');
    expect(routes).toContain('/accounts/:accountRef/360');
    expect(routes).toContain('/accounts/:accountRef/part-payments');
    expect(routes).toContain('/accounts/:accountRef/settlements');
    expect(routes).toContain('/accounts/:accountRef/ptp');
    expect(routes).toContain('/accounts/:accountRef/remarks');
    expect(routes).toContain('/accounts/:accountRef/noc/issue');
  });

  test('account360 service composes collection and financial slices', () => {
    const service = read('modules/admin/services/account-360/account360Service.js');
    expect(service).toMatch(/composeAccount360/);
    expect(service).toMatch(/loanAccountViewService/);
    expect(service).toMatch(/collectionService/);
    expect(service).toMatch(/partPaymentService/);
    expect(service).toMatch(/buildPaymentTimeline/);
  });

  test('loan closure schedules NOC instead of immediate URL', () => {
    const closure = read('modules/loan/services/closure/loanClosureService.js');
    expect(closure).toMatch(/scheduleNocForClosedLoan/);
    expect(closure).not.toMatch(/noc_url: nocUrl/);
  });

  test('settlement closure issues settlement letter and does not schedule NOC', () => {
    const collection = read('modules/collection/services/collectionService.js');
    expect(collection).toMatch(/issueSettlementLetter/);
    expect(collection).not.toMatch(/scheduleNocForClosedLoan/);
  });

  test('daily scheduler processes scheduled NOC issuance', () => {
    const scheduler = read('scripts/daily_scheduler.js');
    expect(scheduler).toMatch(/processScheduledNocs/);
    expect(scheduler).toMatch(/nocIssuance/);
  });

  test('NOC helper uses 3-day delay and keeps placeholder URL helper', () => {
    expect(NOC_DELAY_DAYS).toBe(3);
    expect(buildNocUrl(42)).toContain('/docs/noc/42.pdf');
  });

  test('noc schedule service defines schedule helper and PDF generation', () => {
    const noc = read('modules/loan/services/closure/nocScheduleService.js');
    expect(noc).toMatch(/scheduleNocForClosedLoan/);
    expect(noc).toMatch(/processScheduledNocs/);
    expect(noc).toMatch(/generateAndStoreNocPdf/);
    expect(noc).toMatch(/add\(NOC_DELAY_DAYS, 'days'\)/);
  });

  test('frontend supports LAN account path and Account 360 page', () => {
    const identity = read('../frontend/src/utils/identity/customerIdentity.js');
    const routes = read('../frontend/src/routes/index.jsx');
    const page = read('../frontend/src/pages/admin/Account360Page.jsx');
    const api = read('../frontend/src/lib/api/account360.js');

    expect(identity).toMatch(/LAN\\d\{6,\}/);
    expect(identity).toMatch(/account360Path/);
    expect(routes).toMatch(/accounts\/:accountRef/);
    expect(routes).toMatch(/Account360Page/);
    expect(page).toMatch(/Account 360/);
    expect(api).toMatch(/getAccount360/);
    expect(api).toMatch(/recordPartPayment/);
    expect(api).toMatch(/issueNoc/);
    expect(page).toMatch(/Generate NOC now/);
  });

  test('customer history navigates to account 360 when LAN exists', () => {
    const customerPage = read('../frontend/src/pages/admin/CustomerHistoryPage.jsx');
    expect(customerPage).toMatch(/Open account/);
    expect(customerPage).toMatch(/account360Path/);
    expect(customerPage).toMatch(/isLoanAccountQuery/);
  });
});
