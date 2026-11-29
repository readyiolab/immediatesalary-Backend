jest.mock('../config/database', () => ({
  select: jest.fn(),
  query: jest.fn(),
  queryAll: jest.fn(),
}));
jest.mock('../modules/admin/services/allocation/allocationHelper', () => ({
  activeStaffByRole: jest.fn(),
  activeCreditManagersByBucket: jest.fn(),
  assignOwner: jest.fn(),
  leastLoadedDistribute: jest.fn(),
  inList: jest.fn(),
  recordAssignmentsBatch: jest.fn(),
  listUnassigned: jest.fn(),
}));
jest.mock('../modules/admin/services/allocation/creditBucketClassifier', () => ({
  bulkClassifyAndPersist: jest.fn(),
  classifyAndPersistCreditBucket: jest.fn(),
  BUCKET_CODES: [],
}));
jest.mock('../modules/loan/services/journey/reportStageMap', () => ({
  CREDIT_OPEN: [],
  CREDIT_POSITIVE_COMPLETED: [],
}));

const {
  withRolePipelineStatuses,
  CREDIT_MANAGER_SHARED_STATUSES,
} = require('../config/roleQueueStatuses');
const db = require('../config/database');
const { assertCreditManagerAccess } = require('../modules/admin/services/allocation/creditAllocationService');

describe('credit manager shared visibility', () => {
  beforeEach(() => jest.clearAllMocks());

  test('pipeline allowlist includes closed, rejected, and disbursed for CMs', () => {
    const statuses = withRolePipelineStatuses('credit_manager', ['submitted']);
    for (const status of CREDIT_MANAGER_SHARED_STATUSES) {
      expect(statuses).toContain(status);
    }
  });

  test('assertCreditManagerAccess allows read-only shared statuses without assignment', async () => {
    const staff = { id: 9, role_code: 'credit_manager' };
    for (const status of ['closed', 'rejected', 'offer_rejected', 'disbursed']) {
      await expect(
        assertCreditManagerAccess(
          1,
          staff,
          { credit_assigned_to: 3, application_status: status },
          { readOnly: true }
        )
      ).resolves.toBe(true);
    }
  });

  test('assertCreditManagerAccess still blocks write on shared statuses for non-assignee', async () => {
    const staff = { id: 9, role_code: 'credit_manager' };
    await expect(
      assertCreditManagerAccess(
        1,
        staff,
        { credit_assigned_to: 3, application_status: 'disbursed' },
        { readOnly: false }
      )
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(db.select).not.toHaveBeenCalled();
  });
});
