/**
 * User-facing messages when credit staff cannot recommend an application.
 */
function buildRecommendGateError(gates) {
  if (!gates.panOk) {
    return 'PAN is not verified yet. Open Digitap KYC → Step 2 and run the online PAN check.';
  }
  if (!gates.ekycOk) {
    return 'Aadhaar eKYC is not complete. Open Digitap KYC → Step 1 and finish Aadhaar verification.';
  }
  if (!gates.bankOk) {
    return 'Bank account is not verified. Open Digitap KYC → Step 3 and run the ₹1 deposit check.';
  }
  if (!gates.selfieOk) {
    return 'Selfie verification is incomplete. Open Digitap KYC → Step 4, run Compare Face and Check Live (or send the customer a new selfie link).';
  }
  if (gates.uanOk === false) {
    return 'UAN / employment verification is required. Open Digitap KYC → Employment and verify with UAN or mobile before recommending.';
  }
  return null;
}

module.exports = { buildRecommendGateError };
