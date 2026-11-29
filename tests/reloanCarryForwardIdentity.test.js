jest.mock('../config/database', () => ({
  select: jest.fn(),
  selectAll: jest.fn(),
  insert: jest.fn(),
  update: jest.fn(),
  count: jest.fn(),
  query: jest.fn(),
  queryAll: jest.fn(),
}));
jest.mock('../services/audit/eventService', () => ({ recordEvent: jest.fn(async () => true) }));
jest.mock('../modules/loan/services/application/loanService', () => ({
  updateApplicationStep: jest.fn(async () => true),
}));

const db = require('../config/database');
const eventService = require('../services/audit/eventService');
const {
  carryForwardDocuments,
  carryForwardResidenceProofs,
  resolveBestRecordedCallId,
  autoVerifyMatchingReferences,
} = require('../modules/loan/services/application/reloanCarryForwardService');

describe('reloan identity document carry-forward', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.insert.mockResolvedValue({ insertId: 501 });
    db.query.mockResolvedValue(null);
  });

  test('copies missing aadhaar even after a prior bank_statement carry event', async () => {
    db.query.mockImplementation(async (sql) => {
      if (String(sql).includes('RELOAN_CARRY_FORWARD') && String(sql).includes('bank_statement')) {
        return { id: 9 };
      }
      if (String(sql).includes('RELOAN_CARRY_FORWARD')) return null;
      return null;
    });
    db.selectAll.mockImplementation(async (table, _cols, where) => {
      if (table !== 'tbl_residence_proofs') return [];
      if (String(where).includes('loan_application_id = ?') && !String(where).includes('user_id')) {
        return [{ document_type: 'electricity_bill' }];
      }
      return [
        {
          id: 11,
          loan_application_id: 10,
          document_type: 'aadhaar_front',
          document_url: 's3://aadhaar-front.jpg',
          verification_status: 'verified',
        },
        {
          id: 12,
          loan_application_id: 10,
          document_type: 'aadhaar_back',
          document_url: 's3://aadhaar-back.jpg',
          verification_status: 'verified',
        },
      ];
    });
    db.count.mockResolvedValue(0);

    const result = await carryForwardDocuments(4, 77);

    expect(result.residenceProofs).toBe(2);
    expect(result.bankStatements).toBe(0);
    const insertedTypes = db.insert.mock.calls
      .filter((call) => call[0] === 'tbl_residence_proofs')
      .map((call) => call[1].document_type);
    expect(insertedTypes).toEqual(expect.arrayContaining(['aadhaar_front', 'aadhaar_back']));
    expect(eventService.recordEvent).toHaveBeenCalled();
  });

  test('legacy aadhaar_card becomes front and back when those slots are empty', async () => {
    db.selectAll.mockImplementation(async (table, _cols, where) => {
      if (table !== 'tbl_residence_proofs') return [];
      if (String(where).includes('loan_application_id = ?') && !String(where).includes('user_id')) {
        return [];
      }
      return [
        {
          id: 21,
          loan_application_id: 10,
          document_type: 'aadhaar_card',
          document_url: 's3://aadhaar-card.jpg',
          verification_status: 'verified',
        },
      ];
    });

    const count = await carryForwardResidenceProofs(4, 88);
    expect(count).toBe(2);
    const insertedTypes = db.insert.mock.calls.map((call) => call[1].document_type);
    expect(insertedTypes).toEqual(['aadhaar_front', 'aadhaar_back']);
    expect(db.insert.mock.calls.every((call) => call[1].document_url === 's3://aadhaar-card.jpg')).toBe(true);
  });
});

describe('reloan reference recording link', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('resolveBestRecordedCallId prefers a call that has audio', async () => {
    db.select.mockResolvedValue({ id: 3, recording_key: null, recording_url: null });
    db.query.mockResolvedValue({ id: 99 });
    db.queryAll.mockResolvedValue([]);

    const callId = await resolveBestRecordedCallId({
      id: 55,
      user_id: 4,
      reference_mobile: '9876543210',
      verification_call_id: 3,
    });

    expect(callId).toBe(99);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('reference_id = ?'),
      [55]
    );
  });

  test('autoVerifyMatchingReferences binds verification_call_id to recorded call', async () => {
    db.selectAll
      .mockResolvedValueOnce([
        { id: 201, reference_mobile: '9876543210', source_reference_id: null },
      ])
      .mockResolvedValueOnce([
        {
          id: 55,
          loan_application_id: 10,
          reference_mobile: '9876543210',
          verification_status: 'verified',
          verified_at: new Date().toISOString(),
          verified_by: 1,
          verification_call_id: 3,
          user_id: 4,
        },
      ]);
    db.select.mockResolvedValue({ id: 3, recording_key: null, recording_url: null });
    db.query.mockResolvedValue({ id: 77 });
    db.queryAll.mockResolvedValue([]);
    db.update.mockResolvedValue({ affectedRows: 1 });

    const count = await autoVerifyMatchingReferences(4, 77);

    expect(count).toBe(1);
    expect(db.update).toHaveBeenCalledWith(
      'tbl_reference_details',
      expect.objectContaining({
        verification_status: 'verified',
        auto_verified: 1,
        verification_call_id: 77,
      }),
      'id = ?',
      [201]
    );
  });
});
