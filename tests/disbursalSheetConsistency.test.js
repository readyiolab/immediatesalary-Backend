const fs = require('fs');
const path = require('path');

describe('disbursal ready and sheet selection consistency', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../modules/admin/services/disbursement/disbursalSheetService.js'),
    'utf8'
  );
  const statusSource = fs.readFileSync(
    path.join(__dirname, '../modules/admin/services/applications/applicationQueryService.js'),
    'utf8'
  );
  const disbursementSource = fs.readFileSync(
    path.join(__dirname, '../modules/admin/services/disbursement/disbursementService.js'),
    'utf8'
  );

  test('ready-for-payout excludes active disbursements even when sheet_status is missing', () => {
    expect(source).toMatch(
      /d\.status IN \('queued', 'initiated', 'processing', 'success'\)/
    );
  });

  test('queued sheet treats a missing sheet_status as queued', () => {
    expect(source).toMatch(/COALESCE\(d\.sheet_status, 'queued'\) = 'queued'/);
    expect(source).toMatch(/COALESCE\(d\.sheet_status, 'queued'\) AS sheet_status/);
  });

  test('bank export can target selected disbursements across batches', () => {
    expect(source).toMatch(/async exportSelected\(disbursementIds, adminId/);
    expect(source).toMatch(/WHERE d\.id IN \(\$\{placeholders\}\)/);
    expect(source).toMatch(/rows\.length !== ids\.length/);
  });

  test('partially exported batches remain draft until no queued rows remain', () => {
    expect(source).toMatch(/NOT EXISTS\s*\(\s*SELECT 1 FROM \$\{TABLES\.DISBURSEMENTS\} remaining/);
    expect(source).toMatch(/COALESCE\(remaining\.sheet_status, 'queued'\) = 'queued'/);
  });

  test('held payout applications are separated from export-ready applications', () => {
    expect(source).toMatch(/COALESCE\(la\.payout_hold, 0\) = \$\{heldTab \? '1' : '0'\}/);
    expect(source).toMatch(/if \(!heldTab\) \{\s*where\.push\(/);
    expect(source).toMatch(/async updatePayoutCase\(\s*applicationId,\s*action,\s*reason/);
    expect(source).toMatch(/'super_admin', 'org_admin', 'admin', 'underwriter', 'approver'/);
  });

  test('held cases cannot be queued through a stale selection', () => {
    expect(disbursementSource).toMatch(/payout_hold[\s\S]*?if \(Number\(application\.payout_hold\) === 1\)/);
    expect(disbursementSource).toMatch(/Application is on hold/);
  });

  test('ready sheet and mandate drift healing require completed e-sign', () => {
    expect(source).toMatch(/ESIGN_COMPLETE_SQL/);
    expect(source).toMatch(/AND \$\{ESIGN_COMPLETE_SQL\}/);
  });

  test('queue and final punch enforce e-sign completion server-side', () => {
    expect(disbursementSource).toMatch(/await assertEsignCompleted\(application\)/);
    expect(disbursementSource).toMatch(/if \(!isEsignComplete\(application\)\)/);
  });

  test('payout withdrawal is restricted to payment-pending cases and removes open sheet rows', () => {
    expect(source).toMatch(/Only payout-ready applications can be held or cancelled/);
    expect(statusSource).toMatch(/APPLICATION_STATUS\.PAYMENT_PENDING\]: \[APPLICATION_STATUS\.DISBURSED, APPLICATION_STATUS\.CANCELLED, APPLICATION_STATUS\.REJECTED\]/);
    expect(statusSource).toMatch(/Application \$\{status\} — removed from disbursal sheet/);
  });

  test('payout withdrawal allows queued rows and verified super-admin cancellation of exported, unpunched rows', () => {
    expect(source).toMatch(/const openDisbursements = await db\.queryAll/);
    expect(source).toMatch(/status === 'queued' && sheetStatus === 'queued'/);
    expect(source).toMatch(/roleCode === 'super_admin'/);
    expect(source).toMatch(/accountTeamVerified === true/);
    expect(source).toMatch(/status === 'processing'/);
    expect(source).toMatch(/sheetStatus === 'exported'/);
    expect(source).toMatch(/!row\.punched_at/);
    expect(source).toMatch(/!row\.bank_reference_no/);
    expect(source).toMatch(/case has been punched or is not eligible for cancellation/);
  });
});
