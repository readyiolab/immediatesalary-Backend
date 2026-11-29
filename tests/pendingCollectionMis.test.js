const fs = require('fs');
const path = require('path');
const {
  canDownloadPendingCollectionMis,
  PENDING_COLLECTION_MIS_ROLES,
} = require('../modules/collection/utils/settlementAuth');
const {
  collectAlternateNumbers,
  resolvePendingCollectionFinalStatus,
} = require('../modules/collection/utils/pendingCollectionMis');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Pending Collection MIS + dashboard KPIs', () => {
  test('export route is registered', () => {
    const routes = read('modules/collection/routes/collectionRoutes.js');
    expect(routes).toContain('/mis/pending-export');
    expect(routes).toMatch(/exportPendingCollectionMIS/);
  });

  test('service exports loan-level query with required 15 columns and due_date filter', () => {
    const service = read('modules/collection/services/collectionService.js');
    expect(service).toMatch(/getPendingCollectionMisRows/);
    expect(service).toMatch(/exportPendingCollectionMIS/);
    expect(service).toMatch(/r\.due_date >= \?/);
    expect(service).toMatch(/r\.due_date <= \?/);
    expect(service).toMatch(/Loan Account Number/);
    expect(service).toMatch(/Customer Address/);
    expect(service).toMatch(/Alternate Number/);
    expect(service).toMatch(/Loan Repay Amount/);
    expect(service).toMatch(/Total Collection/);
    expect(service).toMatch(/Loan Disbursed Date/);
    expect(service).toMatch(/Loan Repay Date/);
    expect(service).toMatch(/Today Date/);
    expect(service).toMatch(/New DPD/);
    expect(service).toMatch(/Customer Email ID/);
    expect(service).toMatch(/Official Email ID/);
    expect(service).toMatch(/Collection Caller Name/);
    expect(service).toMatch(/Final Status/);
    expect(service).toMatch(/collectAlternateNumbers/);
    expect(service).toMatch(/REFERENCE_DETAILS/);

    const misFn = service.slice(
      service.indexOf('async getPendingCollectionMisRows'),
      service.indexOf('async exportPendingCollectionMIS')
    );
    expect(misFn).toMatch(/reference_mobile/);
    expect(misFn).toMatch(/up\.current_address/);
    expect(misFn).toMatch(/up\.address/);
    expect(misFn).toMatch(/customerAddress:/);
    expect(misFn).not.toMatch(/LIMIT\s+1/);
  });

  test('collectAlternateNumbers includes all non-primary contacts and dedupes', () => {
    expect(
      collectAlternateNumbers({
        primaryMobile: '9876543210',
        alternateMobile: '9123456780, 9988776655',
        referenceMobiles: ['9123456780', '9000011111', '9876543210'],
      })
    ).toBe('9123456780, 9988776655, 9000011111');

    expect(
      collectAlternateNumbers({
        primaryMobile: '9876543210',
        alternateMobile: null,
        referenceMobiles: [],
      })
    ).toBe('');
  });

  test('resolvePendingCollectionFinalStatus maps Part Payment / Unpaid / Disbursed', () => {
    expect(resolvePendingCollectionFinalStatus({ partPayCount: 1, maxDpd: 5 })).toBe('Part Payment');
    expect(resolvePendingCollectionFinalStatus({ partPayCount: 0, maxDpd: 3 })).toBe('Unpaid');
    expect(resolvePendingCollectionFinalStatus({ partPayCount: 0, maxDpd: 0 })).toBe('Disbursed');
  });

  test('role gate allows collection_manager and underwriter', () => {
    expect(canDownloadPendingCollectionMis('collection_manager')).toBe(true);
    expect(canDownloadPendingCollectionMis('underwriter')).toBe(true);
    expect(canDownloadPendingCollectionMis('operations')).toBe(true);
    expect(canDownloadPendingCollectionMis('operations_manager')).toBe(true);
    expect(canDownloadPendingCollectionMis('super_admin')).toBe(true);
    expect(canDownloadPendingCollectionMis('telecaller')).toBe(false);
    expect(PENDING_COLLECTION_MIS_ROLES.has('underwriter')).toBe(true);
  });

  test('controller checks canDownloadPendingCollectionMis', () => {
    const controller = read('modules/collection/controllers/collectionController.js');
    expect(controller).toMatch(/canDownloadPendingCollectionMis/);
    expect(controller).toMatch(/exportPendingCollectionMIS/);
    expect(controller).toMatch(/Content-Disposition/);
  });

  test('dashboard returns monthly collected, pending, trend, and workflow KPIs', () => {
    const service = read('modules/collection/services/collectionService.js');
    expect(service).toMatch(/pendingThisMonth/);
    expect(service).toMatch(/partPaymentsCollected/);
    expect(service).toMatch(/recoveryRatePct/);
    expect(service).toMatch(/ptpDueToday/);
    expect(service).toMatch(/settlementsPendingApproval/);
    expect(service).toMatch(/trend30Days/);
    expect(service).toMatch(/dpdBuckets/);
  });

  test('frontend wires MIS download and dashboard KPIs', () => {
    const api = read('../frontend/src/lib/api/collection.js');
    const panel = read('../frontend/src/components/admin/collections/PendingCollectionMISPanel.jsx');
    const dashboard = read('../frontend/src/components/admin/collections/CollectionDashboard.jsx');
    const report = read('../frontend/src/components/admin/collections/CollectionReport.jsx');

    expect(api).toMatch(/exportPendingCollectionMIS/);
    expect(api).toMatch(/mis\/pending-export/);
    expect(panel).toMatch(/Pending Collection MIS/);
    expect(panel).toMatch(/startDate/);
    expect(dashboard).toMatch(/PendingCollectionMISPanel|Collected|Pending/);
    expect(report).toMatch(/PendingCollectionMISPanel/);
  });
});
