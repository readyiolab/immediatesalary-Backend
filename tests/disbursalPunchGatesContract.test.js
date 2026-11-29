/**
 * Contract tests mirroring Software Frontend/src/lib/utils/disbursalPunchGates.js
 * Keep in sync: punch readiness uses loan-level mandate_status only.
 */

function isMandateRegisteredForPunch(loanApp) {
  return String(loanApp?.mandate_status || '').toLowerCase() === 'registered';
}

function isPunchReady({ loanApp } = {}) {
  if (!loanApp) return false;
  if (String(loanApp.application_status || '').toLowerCase() === 'disbursed') return false;
  if (String(loanApp.application_status || '').toLowerCase() !== 'payment_pending') return false;
  return isMandateRegisteredForPunch(loanApp);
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

  test('registered loan + payment_pending => punch true', () => {
    const loanApp = {
      application_status: 'payment_pending',
      mandate_status: 'registered',
    };
    expect(isPunchReady({ loanApp })).toBe(true);
  });

  test('registered mandate but not payment_pending => punch false', () => {
    const loanApp = {
      application_status: 'mandate_pending',
      mandate_status: 'registered',
    };
    expect(isPunchReady({ loanApp })).toBe(false);
  });
});
