const {
  buildRejectionReasonMessage,
  isValidRejectionReason,
} = require('../config/rejectionReasons');

describe('internal rejection reason for CIBIL hard reject', () => {
  test('builds a staff-valid message with Low credit score', () => {
    const msg = buildRejectionReasonMessage(
      ['Low credit score'],
      'Bureau credit check hard reject'
    );
    expect(isValidRejectionReason(msg)).toBe(true);
    expect(msg).toMatch(/Low credit score/);
    expect(msg).toMatch(/Bureau credit check hard reject/);
  });
});
