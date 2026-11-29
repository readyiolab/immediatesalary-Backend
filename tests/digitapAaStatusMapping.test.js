const {
  mapTxnStatusToConsent,
  deriveAaSessionReason,
} = require('../services/account-aggregator/digitapBankDataService');

describe('mapTxnStatusToConsent', () => {
  test('empty list is pending / not started', () => {
    const mapped = mapTxnStatusToConsent([]);
    expect(mapped.localStatus).toBe('pending');
    expect(mapped.reason).toBe('not_started');
    expect(mapped.terminal).toBe(false);
  });

  test('only a cancelled attempt is a terminal failure', () => {
    const mapped = mapTxnStatusToConsent([
      { txn_id: 't1', code: 'UserCancelled', status: 'Failure', msg: 'User cancelled the flow' },
    ]);
    expect(mapped.localStatus).toBe('failed');
    expect(mapped.reason).toBe('cancelled');
    expect(mapped.terminal).toBe(true);
    expect(mapped.providerCode).toBe('UserCancelled');
    expect(mapped.txnId).toBe('t1');
  });

  test('cancelled then report generated is granted with the success txn id', () => {
    const mapped = mapTxnStatusToConsent([
      { txn_id: 't1', code: 'UserCancelled', status: 'Failure' },
      { txn_id: 't2', code: 'ReportGenerated', status: 'Success' },
    ]);
    expect(mapped.localStatus).toBe('granted');
    expect(mapped.txnId).toBe('t2');
    expect(mapped.attempts).toHaveLength(2);
  });

  test('success is found regardless of array order', () => {
    const mapped = mapTxnStatusToConsent([
      { txn_id: 't2', code: 'ReportGenerated', status: 'Success' },
      { txn_id: 't1', code: 'UserCancelled', status: 'Failure' },
    ]);
    expect(mapped.localStatus).toBe('granted');
    expect(mapped.txnId).toBe('t2');
  });

  test('success with different code spelling is still granted', () => {
    const mapped = mapTxnStatusToConsent([
      { txn_id: 't9', code: 'report_generated', status: 'SUCCESS' },
    ]);
    expect(mapped.localStatus).toBe('granted');
    expect(mapped.txnId).toBe('t9');
  });

  test('only in progress stays pending and reports that attempt', () => {
    const mapped = mapTxnStatusToConsent([
      { txn_id: 't3', code: 'TxnProcessing', status: 'In Progress' },
    ]);
    expect(mapped.localStatus).toBe('pending');
    expect(mapped.reason).toBe('in_progress');
    expect(mapped.providerCode).toBe('TxnProcessing');
    expect(mapped.txnId).toBe('t3');
  });

  test('cancelled then a newer in-progress attempt is pending, not failed', () => {
    const mapped = mapTxnStatusToConsent([
      { txn_id: 't1', code: 'UserCancelled', status: 'Failure' },
      { txn_id: 't2', code: 'TxnProcessing', status: 'InProgress' },
    ]);
    expect(mapped.localStatus).toBe('pending');
    expect(mapped.providerCode).toBe('TxnProcessing');
    expect(mapped.txnId).toBe('t2');
  });

  test('timestamps decide the newest attempt when present', () => {
    const mapped = mapTxnStatusToConsent([
      { txn_id: 't2', code: 'TxnProcessing', status: 'InProgress', updated_at: '2026-09-27T10:00:00Z' },
      { txn_id: 't1', code: 'UserCancelled', status: 'Failure', updated_at: '2026-09-27T11:00:00Z' },
    ]);
    expect(mapped.localStatus).toBe('failed');
    expect(mapped.txnId).toBe('t1');
  });

  test('consent rejected maps to denied', () => {
    const mapped = mapTxnStatusToConsent([
      { txn_id: 't1', code: 'ConsentRejected', status: 'Failure' },
    ]);
    expect(mapped.localStatus).toBe('denied');
    expect(mapped.reason).toBe('rejected');
  });

  test('approved consent without report yet is pending / processing', () => {
    const mapped = mapTxnStatusToConsent([
      { txn_id: 't1', code: 'ConsentApproved', status: 'Success' },
    ]);
    expect(mapped.localStatus).toBe('pending');
    expect(mapped.reason).toBe('processing');
  });
});

describe('deriveAaSessionReason', () => {
  test('legacy in_progress row with UserCancelled reads as cancelled', () => {
    expect(
      deriveAaSessionReason({
        status: 'in_progress',
        provider_status: 'Failure',
        provider_code: 'UserCancelled',
      })
    ).toBe('cancelled');
  });

  test('stored report means report_ready', () => {
    expect(deriveAaSessionReason({ status: 'granted', raw_report_json: '{}' })).toBe('report_ready');
  });

  test('fresh pending link is not_started', () => {
    expect(deriveAaSessionReason({ status: 'pending' })).toBe('not_started');
  });
});
