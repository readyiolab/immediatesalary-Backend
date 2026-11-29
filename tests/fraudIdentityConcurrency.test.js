/**
 * Concurrency / idempotency contract tests for observation registration SQL.
 */
const fs = require('fs');
const path = require('path');

describe('fraud identity concurrency contracts', () => {
  test('migration 182 adds unique observation key and peer covering index', () => {
    const sql = fs.readFileSync(
      path.join(__dirname, '../migrations/182_fraud_identity_perf.sql'),
      'utf8'
    );
    expect(sql).toMatch(/uk_obs_user_type_fp_app/);
    expect(sql).toMatch(/loan_application_id_key/);
    expect(sql).toMatch(/idx_obs_fp_type_user_app/);
    expect(sql).toMatch(/idx_dbd_acct_ifsc/);
    expect(sql).toMatch(/idx_la_device_created/);
    expect(sql).toMatch(/idx_la_ip_created/);
  });

  test('recordObservation uses ON DUPLICATE KEY UPDATE', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../services/fraud/identityObservationService.js'),
      'utf8'
    );
    expect(src).toMatch(/ON DUPLICATE KEY UPDATE/);
    expect(src).toMatch(/findPeersByFingerprintsBatch/);
    expect(src).toMatch(/buildBatchPeerSql/);
    expect(src).toMatch(/USER_OBS_CAP/);
  });

  test('evaluate coalesces concurrent calls and registers identity before peer scoring', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../services/fraud/fraudDetectionService.js'),
      'utf8'
    );
    expect(src).toMatch(/distributedLock\.acquireLock/);
    expect(src).toMatch(/distributedLock\.coalesce/);
    expect(src).toMatch(/recordApplicationIdentitySnapshot/);
    expect(src).toMatch(/collectIdentityMatches/);
    // Snapshot before scoring pan from idMatches
    const snapIdx = src.indexOf('recordApplicationIdentitySnapshot');
    const panObsIdx = src.indexOf('idMatches.pan');
    expect(snapIdx).toBeGreaterThan(0);
    expect(panObsIdx).toBeGreaterThan(snapIdx);
    expect(src).toMatch(/potentialIdentityMatches/);
    expect(src).toMatch(/reused: true/);
  });

  test('WEIGHTS unchanged for linkage rules', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../services/fraud/fraudDetectionService.js'),
      'utf8'
    );
    expect(src).toMatch(/LINKAGE_PAN_ACTIVE:\s*70/);
    expect(src).toMatch(/LINKAGE_BANK_IDENTITY_DRIFT:\s*75/);
    expect(src).toMatch(/LINKAGE_AADHAAR_ANY:\s*80/);
    expect(src).toMatch(/PENNY_NAME_LOW:\s*25/);
  });
});
