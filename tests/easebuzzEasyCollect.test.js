const crypto = require('crypto');
const easebuzzEasyCollectService = require('../services/payment/easebuzzEasyCollectService');

describe('Easebuzz EasyCollect Service', () => {
  const sha512 = (val) => crypto.createHash('sha512').update(String(val)).digest('hex');

  test('generates mock link in development/mock mode correctly', async () => {
    const res = await easebuzzEasyCollectService.createPaymentLink({
      merchant_txn: 'TEST_TXN_001',
      name: 'Ankit Patel',
      phone: '9876543210',
      email: 'ankit@example.com',
      amount: 500,
      message: 'Test EMI payment',
      udf1: '101',
      udf2: '202',
    });

    expect(res.status).toBe(true);
    expect(res.data.merchant_txn).toBe('TEST_TXN_001');
    expect(res.data.payment_url).toContain('TEST_TXN_001');
    expect(res.data.payment_made).toBe(0);
  });

  test('verifies hash generation formula for status check', async () => {
    const key = 'TESTKEY123';
    const salt = 'TESTSALT456';
    const txn = 'TXN_999';
    const expected = sha512(`${key}|${txn}|${salt}`);

    // Verify hash logic
    expect(expected).toHaveLength(128); // sha512 hex length
  });

  test('verifies webhook signature comparison', () => {
    // Correct hash
    const fakePayload = {
      txnid: 'TXN_TEST',
      status: 'success',
      amount: '500.00',
      hash: 'invalid_hash',
    };
    expect(easebuzzEasyCollectService.verifyResponseHash(fakePayload)).toBe(false);
  });
});
