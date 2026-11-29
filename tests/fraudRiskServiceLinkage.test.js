/**
 * Unit test for riskService.checkLinkage with mocked db.
 */

jest.mock('../config/database', () => ({
  select: jest.fn(),
  queryAll: jest.fn(),
  insert: jest.fn().mockResolvedValue({ insertId: 1 }),
  count: jest.fn(),
}));

const db = require('../config/database');
const riskService = require('../services/audit/riskService');
const { bankFingerprint } = require('../utils/fraud/bankFingerprint');

describe('riskService.checkLinkage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('flags hard PAN linkage when peer has open loan', async () => {
    db.queryAll.mockImplementation(async (sql) => {
      if (sql.includes('USER_PROFILES') || sql.includes('tbl_user_profiles')) {
        return [{ user_id: 99 }];
      }
      return [];
    });
    db.select.mockImplementation(async (table) => {
      if (String(table).includes('loan_applications') || String(table).includes('LOAN')) {
        return { id: 1 };
      }
      return null;
    });

    // Force table name path — select uses TABLES.LOAN_APPLICATIONS string
    db.select.mockResolvedValue({ id: 1 });

    const risks = await riskService.checkLinkage(1, { pancard: 'ABCDE1234F' });
    expect(risks.some((r) => r.type === 'linkage_pan')).toBe(true);
    expect(risks.find((r) => r.type === 'linkage_pan').hard).toBe(true);
  });

  test('checks bank via fingerprint on disbursal table', async () => {
    const fp = bankFingerprint({ account_number: '123456789012', ifsc_code: 'HDFC0001234' });
    db.queryAll.mockImplementation(async (sql) => {
      if (sql.includes('account_fingerprint') || sql.includes('disbursal_bank')) {
        return [{ user_id: 55 }];
      }
      return [];
    });
    db.select.mockResolvedValue(null); // no open loan → soft

    const risks = await riskService.checkLinkage(1, {
      bankAccount: '123456789012',
      bankIfsc: 'HDFC0001234',
      bankFingerprint: fp,
    });
    expect(risks.some((r) => r.type === 'linkage_bank')).toBe(true);
    expect(risks.find((r) => r.type === 'linkage_bank').hard).toBe(false);
  });
});
