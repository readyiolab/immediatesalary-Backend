jest.mock('../config/database', () => ({ select: jest.fn() }));

const { isEsignComplete } = require('../utils/loan/esignCompletion');

describe('loan agreement e-sign completion gate', () => {
  test('does not treat video or payment-pending state as e-sign completion', () => {
    expect(
      isEsignComplete({
        application_status: 'payment_pending',
        esign_status: 'sent',
        video_status: 'verified',
      })
    ).toBe(false);
  });

  test('does not trust an application workflow status without signed evidence', () => {
    expect(
      isEsignComplete({
        application_status: 'esign_completed',
        esign_status: 'pending',
      })
    ).toBe(false);
  });

  test.each(['signed', 'completed', 'SIGNED'])(
    'accepts signed application status %s',
    (esignStatus) => {
      expect(isEsignComplete({ esign_status: esignStatus })).toBe(true);
    }
  );

  test('accepts a signed e-sign document record', () => {
    expect(isEsignComplete({ esign_status: 'sent', has_signed_esign: 1 })).toBe(true);
  });

  test('does not treat a string zero from the database as a signed document', () => {
    expect(isEsignComplete({ esign_status: 'sent', has_signed_esign: '0' })).toBe(false);
  });
});
