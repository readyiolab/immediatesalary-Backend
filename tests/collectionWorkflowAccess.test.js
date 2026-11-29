const fs = require('fs');
const path = require('path');
const { planBucketAllocation } = require('../modules/collection/utils/collectionAllocation');
const { collectionAssignSql, canAllocateCollectors } = require('../modules/collection/utils/collectionScope');
const { canReadStaffDirectory, canMutateStaffDirectory } = require('../utils/staffDirectoryAccess');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('collection allocation', () => {
  const buckets = [
    { id: 1, bucket_name: '1-30', min_dpd: 1, max_dpd: 30 },
    { id: 2, bucket_name: '31-60', min_dpd: 31, max_dpd: 60 },
  ];

  test('round-robin respects the daily case cap and skips an empty bucket', () => {
    const agents = [
      { admin_id: 10, bucket_id: 1, daily_workload_limit: 1 },
      { admin_id: 11, bucket_id: 1, daily_workload_limit: 2 },
    ];
    const loans = [
      { loan_application_id: 1, dpd: 5 },
      { loan_application_id: 2, dpd: 6 },
      { loan_application_id: 3, dpd: 7 },
      { loan_application_id: 4, dpd: 8 },
      { loan_application_id: 5, dpd: 40 },
    ];
    const plan = planBucketAllocation(loans, agents, buckets);
    expect(plan.assignedCount).toBe(3);
    expect(plan.updatesByAgent.get(10)).toEqual([1]);
    expect(plan.updatesByAgent.get(11)).toEqual([2, 3]);
    expect(plan.skipped).toEqual([
      { bucket: '1-30', count: 1 },
      { bucket: '31-60', count: 1 },
    ]);
    expect(plan.emptyBuckets).toEqual(['31-60']);
    expect(plan.unmatched).toBe(0);
  });

  test('service writes collection_assigned_to and does not fall back onto telecaller owners', () => {
    const service = read('modules/collection/services/collectionService.js');
    const fn = service.slice(
      service.indexOf('async allocateAgentsToBuckets'),
      service.indexOf('async listCollectionBuckets')
    );
    expect(fn).toMatch(/SET collection_assigned_to = \?/);
    expect(fn).not.toMatch(/SET assigned_to/);
    expect(fn).not.toMatch(/fallback_round_robin/);
    expect(fn).toMatch(/collection_executive/);

    const eligible = service.slice(
      service.indexOf('async listEligibleCollectionAdmins'),
      service.indexOf('async listTeamExecutiveIds')
    );
    expect(eligible).toMatch(/collection_executive/);
    expect(eligible).toMatch(/parent_admin_id/);
    expect(eligible).not.toMatch(/telecaller/);
    expect(eligible).not.toMatch(/super_admin/);
  });

  test('today-work filters are sargable and counts are separate from the page', () => {
    const service = read('modules/collection/services/collectionService.js');
    const fn = service.slice(
      service.indexOf('async getTodayWorkQueue'),
      service.indexOf('async getCollectorProductivity')
    );
    expect(fn).toMatch(/collection_assigned_to/);
    expect(fn).toMatch(/next_follow_up_date < DATE_ADD\(CURDATE\(\), INTERVAL 1 DAY\)/);
    expect(fn).not.toMatch(/DATE\(cf\.next_follow_up_date\)/);
    expect(fn).toMatch(/due_date <= DATE_SUB\(CURDATE\(\), INTERVAL 10 DAY\)/);
    expect(fn).toMatch(/SELECT COUNT\(\*\) AS total/);
    expect(fn).not.toMatch(/rows\.length/);
  });
});

describe('collection scope', () => {
  test('assignment filter uses collection_assigned_to and an empty team matches nothing', () => {
    expect(collectionAssignSql('la.collection_assigned_to', null)).toEqual({ sql: '', params: [] });
    expect(collectionAssignSql('la.collection_assigned_to', [])).toEqual({ sql: ' AND 1 = 0', params: [] });
    expect(collectionAssignSql('la.collection_assigned_to', 4)).toEqual({
      sql: ' AND la.collection_assigned_to = ?',
      params: [4],
    });
    expect(collectionAssignSql('la.collection_assigned_to', [8, 9]).sql).toContain('IN (?,?)');
  });

  test('only a collection manager or super admin can assign collectors', () => {
    expect(canAllocateCollectors('collection_manager')).toBe(true);
    expect(canAllocateCollectors('super_admin')).toBe(true);
    expect(canAllocateCollectors('org_admin')).toBe(true);
    expect(canAllocateCollectors('collection_executive')).toBe(false);
    expect(canAllocateCollectors('telecaller')).toBe(false);
  });

  test('a collection executive can record a payment and cannot approve it', () => {
    const auth = read('modules/collection/utils/settlementAuth.js');
    const maker = auth.slice(auth.indexOf('COLLECTION_PUNCH_MAKER_ROLES'), auth.indexOf('/** Managers may approve'));
    const punchChecker = auth.slice(
      auth.indexOf('COLLECTION_PUNCH_CHECKER_ROLES'),
      auth.indexOf('COLLECTION_PUNCH_ELEVATED_CHECKER_ROLES')
    );
    const elevated = auth.slice(
      auth.indexOf('COLLECTION_PUNCH_ELEVATED_CHECKER_ROLES'),
      auth.indexOf('function normalizeRoleCode')
    );
    expect(maker).toMatch(/collection_executive/);
    expect(punchChecker).toMatch(/collection_manager/);
    expect(punchChecker).not.toMatch(/collection_executive/);
    expect(elevated).not.toMatch(/collection_manager/);
    expect(auth).toMatch(/function isCollectionPunchMaker[\s\S]*COLLECTION_PUNCH_MAKER_ROLES/);
    expect(auth).toMatch(/function isCollectionPunchChecker[\s\S]*COLLECTION_PUNCH_CHECKER_ROLES/);
    expect(auth).toMatch(/function isCollectionPunchElevatedChecker[\s\S]*COLLECTION_PUNCH_ELEVATED_CHECKER_ROLES/);
  });
});

describe('admin except role management', () => {
  test('org_admin can read staff and only super admin can change staff or roles', () => {
    expect(canReadStaffDirectory('org_admin')).toBe(true);
    expect(canReadStaffDirectory('super_admin')).toBe(true);
    expect(canReadStaffDirectory('telecaller')).toBe(false);
    expect(canReadStaffDirectory('collection_manager')).toBe(false);
    expect(canMutateStaffDirectory('org_admin')).toBe(false);
    expect(canMutateStaffDirectory('super_admin')).toBe(true);
  });

  test('staff writes and role writes stay super-admin only', () => {
    const routes = read('modules/admin/routes/roleRoutes.js');
    expect(routes).toMatch(/router\.get\('\/users\/all', authenticate, staffDirectoryRead/);
    expect(routes).toMatch(/router\.get\('\/users\/:id', authenticate, staffDirectoryRead/);
    expect(routes).toMatch(/router\.post\('\/users', authenticate, superAdminOnly/);
    expect(routes).toMatch(/router\.put\('\/users\/:id', authenticate, superAdminOnly/);
    expect(routes).toMatch(/router\.delete\('\/users\/:id', authenticate, superAdminOnly/);
    expect(routes).toMatch(/router\.get\('\/', authenticate, staffDirectoryRead/);
    expect(routes).toMatch(/router\.get\('\/:id', authenticate, staffDirectoryRead/);
    expect(routes).toMatch(/router\.post\('\/', authenticate, operatorAdminOnly/);
    expect(routes).toMatch(/router\.put\('\/:id', authenticate, operatorAdminOnly/);
    expect(routes).toMatch(/router\.delete\('\/:id', authenticate, operatorAdminOnly/);
    expect(routes).toMatch(/orgAdminBlockedFromSuperAdmin/);
  });
});
