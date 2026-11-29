/**
 * Contract mirror of Software Frontend/src/lib/api/isRequestCancelled.js
 * Keep in sync: CancelledError (RQ) and CanceledError (axios) must both be ignored in UI.
 */
function isRequestCancelled(err) {
  if (!err) return false;
  const name = String(err.name || '');
  if (
    name === 'CancelledError' ||
    name === 'CanceledError' ||
    name === 'AbortError'
  ) {
    return true;
  }
  if (err.code === 'ERR_CANCELED' || Boolean(err.__CANCEL__)) return true;
  return /cancel+ed/i.test(String(err.message || ''));
}

describe('isRequestCancelled contract', () => {
  test('true for TanStack CancelledError', () => {
    expect(isRequestCancelled({ name: 'CancelledError', message: 'CancelledError' })).toBe(true);
  });

  test('true for axios CanceledError', () => {
    expect(isRequestCancelled({ name: 'CanceledError', code: 'ERR_CANCELED' })).toBe(true);
  });

  test('true for AbortError', () => {
    expect(isRequestCancelled({ name: 'AbortError' })).toBe(true);
  });

  test('false for normal load failures', () => {
    expect(isRequestCancelled(new Error('Failed to load'))).toBe(false);
    expect(isRequestCancelled({ message: 'Network Error' })).toBe(false);
  });
});
