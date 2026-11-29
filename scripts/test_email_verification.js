/**
 * Test script for QuickEmailVerification
 *
 * Usage:
 *   node scripts/test_email_verification.js <email>
 *   node scripts/test_email_verification.js test@example.com
 */
require('../config/dotenvConfig');
const quickEmailVerificationService = require('../services/verification/quickEmailVerificationService');

const emailToTest = process.argv[2] || 'richard@quickemailverification.com';

async function main() {
  console.log(`Testing QuickEmailVerification for: ${emailToTest}`);
  console.log(`API Key configured: ${quickEmailVerificationService.getApiKey() ? 'YES' : 'NO (check QUICK_EMAIL_VERIFICATION_API_KEY in .env)'}`);

  try {
    const result = await quickEmailVerificationService.verifyEmail(emailToTest);
    console.log('\n--- Verification Result ---');
    console.dir(result, { depth: null, colors: true });

    if (result.success && result.result !== 'unknown') {
      console.log(`\nEmail Valid/Deliverable? ${result.isDeliverable ? '✅ YES' : '❌ NO'}`);
      console.log(`Disposable / Temp Email? ${result.disposable ? '⚠️ YES' : '✅ NO'}`);
      console.log(`MX Record exists? ${result.mx_record ? '✅ YES' : '❌ NO'}`);
      if (result.did_you_mean) {
        console.log(`Typo suggestion (did you mean): ${result.did_you_mean}`);
      }
    }
  } catch (err) {
    console.error('Test failed with error:', err.message);
  }
}

main();
