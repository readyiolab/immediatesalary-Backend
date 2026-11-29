const fs = require('fs');
const path = require('path');

describe('security ownership contracts', () => {
  test('customer loan submit path is ownership-gated in routes', () => {
    const routes = fs.readFileSync(
      path.join(__dirname, '../modules/loan/routes/loanRoutes.js'),
      'utf8'
    );
    expect(routes).toMatch(/submit/);
    expect(routes).toMatch(/verifyLoanOwnership|authenticate/);
  });

  test('document CAM/sanction and payment create-link stay ownership/admin gated', () => {
    const docs = fs.readFileSync(
      path.join(__dirname, '../modules/document/routes/documentRoutes.js'),
      'utf8'
    );
    const payments = fs.readFileSync(
      path.join(__dirname, '../modules/payment/routes/paymentRoutes.js'),
      'utf8'
    );
    expect(docs).toMatch(/verifyLoanOwnership/);
    expect(payments).toMatch(/adminOnly/);
    expect(payments).toMatch(/easycollect\/create-link/);
  });

  test('uploadUserContext blocks customer targetUserId', () => {
    const src = fs.readFileSync(path.join(__dirname, '../middleware/uploadUserContext.js'), 'utf8');
    expect(src).toMatch(/targetUserId is only allowed for staff/);
  });

  test('migration 178 creates fraud assessments + fingerprints', () => {
    const sql = fs.readFileSync(
      path.join(__dirname, '../migrations/178_fraud_assessments.sql'),
      'utf8'
    );
    expect(sql).toMatch(/tbl_fraud_assessments/);
    expect(sql).toMatch(/bank_account_fingerprint/);
    expect(sql).toMatch(/account_fingerprint/);
    expect(sql).toMatch(/content_hash/);
  });
});
