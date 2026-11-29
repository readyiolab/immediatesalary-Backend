jest.mock('../config/database', () => ({
  query: jest.fn(),
  queryAll: jest.fn(),
  selectAll: jest.fn(),
  select: jest.fn(),
  insert: jest.fn(),
  update: jest.fn(),
}));

jest.mock('../utils/infra/redisClient', () => ({
  duplicate: jest.fn(() => ({
    on: jest.fn().mockReturnThis(),
    subscribe: jest.fn(),
  })),
  publish: jest.fn().mockResolvedValue(1),
}));

jest.mock('../utils/infra/redis', () => ({}));

jest.mock('../modules/admin/services/shared/shared', () => {
  const actual = jest.requireActual('../modules/admin/services/shared/shared');
  return {
    ...actual,
    logAdminActivity: jest.fn().mockResolvedValue({ insertId: 1 }),
    rabbitmqService: {
      ...actual.rabbitmqService,
      publishEvent: jest.fn().mockReturnValue(false),
    },
    eventService: {
      ...actual.eventService,
      recordEvent: jest.fn().mockResolvedValue({}),
    },
  };
});

jest.mock('../middleware/cacheMiddleware', () => ({
  clearApplicationStakeholderCaches: jest.fn().mockResolvedValue(undefined),
}));

const db = require('../config/database');
const applicationQueryService = require('../modules/admin/services/applications/applicationQueryService');

describe('Rejected application status recovery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.select.mockResolvedValue({
      id: 218,
      user_id: 53,
      lead_id: 'LM000218',
      application_status: 'rejected',
      esign_status: null,
      esign_completed_at: null,
    });
  });

  test('only super admins can reopen rejected cases to under_review', async () => {
    await expect(
      applicationQueryService.updateLoanApplicationStatus(
        218,
        { status: 'under_review' },
        42,
        null,
        'credit_manager'
      )
    ).rejects.toThrow(/terminal state \(rejected\)/i);

    await expect(
      applicationQueryService.updateLoanApplicationStatus(
        218,
        { status: 'under_review' },
        42,
        null,
        'org_admin'
      )
    ).rejects.toThrow(/terminal state \(rejected\)/i);
    expect(db.update).not.toHaveBeenCalled();

    db.query.mockResolvedValue({ email: 'customer@example.com' });
    await applicationQueryService.updateLoanApplicationStatus(
      218,
      { status: 'under_review' },
      1,
      null,
      'SUPER_ADMIN'
    );

    expect(db.update).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        application_status: 'under_review',
        customer_status: 'under_review',
        internal_status: 'under_review',
        rejection_reason: null,
        rejected_at: null,
      }),
      'id = ?',
      [218]
    );
  });

  test('super admins still cannot reopen closed applications', async () => {
    db.select.mockResolvedValueOnce({
      id: 218,
      user_id: 53,
      application_status: 'closed',
      esign_status: null,
      esign_completed_at: null,
    });

    await expect(
      applicationQueryService.updateLoanApplicationStatus(
        218,
        { status: 'under_review' },
        1,
        null,
        'super_admin'
      )
    ).rejects.toThrow(/terminal state \(closed\)/i);
    expect(db.update).not.toHaveBeenCalled();
  });
});
