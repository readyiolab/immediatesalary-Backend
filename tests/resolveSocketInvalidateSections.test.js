const { resolveSocketInvalidateSections } = require('./helpers/resolveSocketInvalidateSections');

describe('resolveSocketInvalidateSections', () => {
  test('defaults to all lazy sections for unknown events', () => {
    expect(resolveSocketInvalidateSections({})).toEqual(['documents', 'kyc', 'bank', 'journey']);
    expect(resolveSocketInvalidateSections(null)).toEqual(['documents', 'kyc', 'bank', 'journey']);
  });

  test('maps ESIGN_INITIATED / ESIGN_ERROR to documents + kyc', () => {
    expect(resolveSocketInvalidateSections({ type: 'ESIGN_INITIATED' })).toEqual(['documents', 'kyc']);
    expect(resolveSocketInvalidateSections({ type: 'ESIGN_ERROR' })).toEqual(['documents', 'kyc']);
    expect(resolveSocketInvalidateSections({ status: 'esign_completed' })).toEqual(['documents', 'kyc']);
  });

  test('maps document types to documents (and bank when statement)', () => {
    expect(resolveSocketInvalidateSections({ type: 'DOCUMENT_UPLOADED' })).toEqual(['documents']);
    expect(
      resolveSocketInvalidateSections({ type: 'DOCUMENT_UPLOADED', message: 'bank statement saved' })
    ).toEqual(['documents', 'bank']);
  });

  test('kyc_webhook source narrows to kyc + documents', () => {
    expect(resolveSocketInvalidateSections({}, { source: 'kyc_webhook' })).toEqual(['kyc', 'documents']);
  });

  test('esign_success source narrows to documents + kyc', () => {
    expect(resolveSocketInvalidateSections({}, { source: 'esign_success' })).toEqual(['documents', 'kyc']);
  });
});
