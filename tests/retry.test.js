const { calculateDelay, withRetry } = require('../utils/infra/retry');

describe('retry exponential backoff', () => {
  const baseOptions = {
    baseDelay: 1000,
    maxDelay: 30000,
    factor: 2,
    jitter: 0.3,
  };

  test('calculateDelay grows exponentially and stays within jitter bounds', () => {
    for (let attempt = 1; attempt <= 5; attempt++) {
      const expected = 1000 * Math.pow(2, attempt - 1);
      const min = expected * 0.7;
      const max = Math.min(expected * 1.3, 30000);
      for (let i = 0; i < 20; i++) {
        const delay = calculateDelay(attempt, baseOptions);
        expect(delay).toBeGreaterThanOrEqual(min - 0.01);
        expect(delay).toBeLessThanOrEqual(max + 0.01);
      }
    }
  });

  test('calculateDelay respects maxDelay cap', () => {
    const opts = { ...baseOptions, maxDelay: 2500 };
    for (let i = 0; i < 10; i++) {
      expect(calculateDelay(10, opts)).toBeLessThanOrEqual(2500);
    }
  });

  test('withRetry stops at maxAttempts', async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls += 1;
          const err = new Error('timeout');
          err.code = 'ETIMEDOUT';
          throw err;
        },
        { maxAttempts: 3, baseDelay: 1, maxDelay: 5, jitter: 0, context: 'test' }
      )
    ).rejects.toThrow('timeout');
    expect(calls).toBe(3);
  });

  test('withRetry succeeds after transient failures', async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls < 2) {
          const err = new Error('reset');
          err.code = 'ECONNRESET';
          throw err;
        }
        return 'ok';
      },
      { maxAttempts: 3, baseDelay: 1, maxDelay: 5, jitter: 0, context: 'test-ok' }
    );
    expect(result).toBe('ok');
    expect(calls).toBe(2);
  });
});
