jest.mock('../config/database', () => ({
  select: jest.fn(),
  queryAll: jest.fn(),
  insert: jest.fn(),
  update: jest.fn(),
}));

const db = require('../config/database');
const service = require('../services/audit/blockedIdentifierService');

describe('blockedIdentifierService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('rejects invalid type', async () => {
    await expect(
      service.addBlockedIdentifier({ identifierType: 'foo', identifierValue: 'x', reason: 'r' }, 1)
    ).rejects.toThrow(/must be one of/);
  });

  test('inserts new block', async () => {
    db.select.mockResolvedValue(null);
    db.insert.mockResolvedValue({ insertId: 42 });
    const result = await service.addBlockedIdentifier(
      { identifierType: 'ip', identifierValue: '1.2.3.4', reason: 'abuse' },
      9
    );
    expect(result).toEqual({ id: 42, reactivated: false });
    expect(db.insert).toHaveBeenCalled();
  });

  test('reactivates existing block', async () => {
    db.select.mockResolvedValue({ id: 7, is_active: 0 });
    db.update.mockResolvedValue({ affectedRows: 1 });
    const result = await service.addBlockedIdentifier(
      { identifierType: 'ip', identifierValue: '1.2.3.4', reason: 'again' },
      9
    );
    expect(result).toEqual({ id: 7, reactivated: true });
    expect(db.update).toHaveBeenCalled();
  });
});
