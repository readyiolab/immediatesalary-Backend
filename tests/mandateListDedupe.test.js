const { dedupeMandatesByLoan } = require('../utils/mandate/mandateListDedupe');

describe('dedupeMandatesByLoan', () => {
  test('keeps one row per loan preferring registered over failed', () => {
    const rows = [
      {
        loan_application_id: 51,
        application_no: 'IR000051',
        status: 'failed',
        umrn: 'SBIN7030711261075708',
        transaction_id: 'TXN-FAIL',
        created_at: '2026-11-07T10:00:00Z',
      },
      {
        loan_application_id: 51,
        application_no: 'IR000051',
        status: 'registered',
        umrn: 'SBIN7030711261075708',
        transaction_id: 'TXN-OK',
        created_at: '2026-11-07T12:00:00Z',
      },
    ];

    const result = dedupeMandatesByLoan(rows);
    expect(result).toHaveLength(1);
    expect(result[0].status).toBe('registered');
    expect(result[0].transaction_id).toBe('TXN-OK');
  });

  test('prefers row matching loan_mandate_status when set', () => {
    const rows = [
      {
        loan_application_id: 51,
        status: 'registered',
        loan_mandate_status: 'failed',
        transaction_id: 'TXN-REG',
      },
      {
        loan_application_id: 51,
        status: 'failed',
        loan_mandate_status: 'failed',
        transaction_id: 'TXN-FAIL',
      },
    ];

    const result = dedupeMandatesByLoan(rows);
    expect(result).toHaveLength(1);
    expect(result[0].status).toBe('failed');
    expect(result[0].transaction_id).toBe('TXN-FAIL');
  });

  test('falls back to application_no when loan_application_id missing', () => {
    const rows = [
      { application_no: 'IR000051', status: 'pending', transaction_id: 'A' },
      { application_no: 'IR000051', status: 'registered', transaction_id: 'B' },
      { application_no: 'IR000099', status: 'failed', transaction_id: 'C' },
    ];

    const result = dedupeMandatesByLoan(rows);
    expect(result).toHaveLength(2);
    const ir51 = result.find((r) => r.application_no === 'IR000051');
    expect(ir51.status).toBe('registered');
  });
});
