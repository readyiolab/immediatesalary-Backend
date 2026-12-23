/**
 * Contract tests mirroring Software Frontend/src/lib/utils/disbursalPunchGates.js
 * Keep in sync: punch readiness requires the loan-level mandate and signed agreement.
 */

function isMandateRegisteredForPunch(loanApp) {
  return String(loanApp?.mandate_status || '').toLowerCase() === 'registered';
}

function isPunchReady({ loanApp, esignDocs = [] } = {}) {
  if (!loanApp) return false;
  if (String(loanApp.application_status || '').toLowerCase() === 'disbursed') return false;
  if (String(loanApp.application_status || '').toLowerCase() !== 'payment_pending') return false;
  return (
    isMandateRegisteredForPunch(loanApp) &&
    esignDocs.some(
      (doc) =>
        String(doc.loan_application_id) === String(loanApp.id) &&
        ['loan_agreement', 'combined_agreement'].includes(
          String(doc.document_type || '').toLowerCase()
        ) &&
        ['signed', 'completed', 'success'].includes(
          String(doc.esign_status || doc.status || '').toLowerCase()
        )
    )
  );
}

describe('disbursalPunchGates contract (loan-level mandate_status)', () => {
  test('failed loan + registered registration row => punch false', () => {
    const loanApp = {
      application_status: 'payment_pending',
      mandate_status: 'failed',
    };
    const mandateRegistration = { status: 'registered' };

    expect(isMandateRegisteredForPunch(loanApp, mandateRegistration)).toBe(false);
    expect(isPunchReady({ loanApp, mandateRegistration })).toBe(false);
  });

  test('registered mandate + signed loan agreement + payment_pending => punch true', () => {
    const loanApp = {
      application_status: 'payment_pending',
      mandate_status: 'registered',
      id: 12,
    };
    expect(isPunchReady({ loanApp, esignDocs: [] })).toBe(false);
    expect(
      isPunchReady({
        loanApp,
        esignDocs: [{
          loan_application_id: 12,
          document_type: 'loan_agreement',
          esign_status: 'signed',
        }],
      })
    ).toBe(true);
  });

  test('registered mandate but not payment_pending => punch false', () => {
    const loanApp = {
      application_status: 'mandate_pending',
      mandate_status: 'registered',
    };
    expect(isPunchReady({ loanApp })).toBe(false);
  });
});
