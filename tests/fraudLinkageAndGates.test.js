const fs = require('fs');
const path = require('path');
const { banksAligned, fingerprintFromMandate } = require('../services/fraud/bankMandateGate');
const { bankFingerprint } = require('../utils/fraud/bankFingerprint');

describe('bank↔mandate alignment', () => {
  test('banksAligned when fingerprints match', () => {
    const fp = bankFingerprint({ account_number: '987654321098', ifsc_code: 'SBIN0001234' });
    const bank = { account_number: '987654321098', ifsc_code: 'SBIN0001234', account_fingerprint: fp };
    const mandate = { bank_account_fingerprint: fp, status: 'registered' };
    expect(banksAligned(bank, mandate)).toBe(true);
  });

  test('banksAligned false on drift', () => {
    const fpA = bankFingerprint({ account_number: '111111111111', ifsc_code: 'SBIN0001111' });
    const fpB = bankFingerprint({ account_number: '222222222222', ifsc_code: 'SBIN0002222' });
    const bank = { account_fingerprint: fpA };
    const mandate = { bank_account_fingerprint: fpB };
    expect(banksAligned(bank, mandate)).toBe(false);
  });

  test('fingerprintFromMandate reads provider_response fallback', () => {
    const fp = 'abc123fingerprint';
    const mandate = { provider_response: JSON.stringify({ bank_account_fingerprint: fp }) };
    expect(fingerprintFromMandate(mandate)).toBe(fp);
  });
});

describe('Phase A stop-loss contracts in source', () => {
  test('assist e-sign no longer auto-sets is_verified=1', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../modules/admin/services/applications/documentService.js'),
      'utf8'
    );
    expect(src).not.toMatch(/Auto-verifying bank account/);
    expect(src).toMatch(/must NOT auto-verify bank/);
  });

  test('checkLinkage uses DISBURSAL_BANK_DETAILS not BANK_DETAILS', () => {
    const src = fs.readFileSync(path.join(__dirname, '../services/audit/riskService.js'), 'utf8');
    expect(src).toMatch(/DISBURSAL_BANK_DETAILS/);
    expect(src).not.toMatch(/TABLES\.BANK_DETAILS/);
  });

  test('customer DigiLocker force is blocked', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../modules/kyc/controllers/kycController.js'),
      'utf8'
    );
    expect(src).toMatch(/Cannot force re-run DigiLocker/);
    expect(src).toMatch(/force: false/);
  });

  test('disbursement wires pre-disburse fraud gates', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../modules/admin/services/disbursement/disbursementService.js'),
      'utf8'
    );
    expect(src).toMatch(/assertPreDisbursementFraudGates/);
    expect(src).toMatch(/assertNoOpenFraudHold/);
    expect(src).toMatch(/assertBankMatchesMandate/);
  });

  test('bank update freezes after mandate', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../services/bank/disbursalBankUpdateService.js'),
      'utf8'
    );
    expect(src).toMatch(/assertBankEditable/);
  });
});

describe('security: ownership helpers exist for document save', () => {
  test('saveResidenceProof calls assertUserCanAccessObject', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../modules/document/controllers/documentController.js'),
      'utf8'
    );
    expect(src).toMatch(/assertUserCanAccessObject\(userId/);
  });
});
