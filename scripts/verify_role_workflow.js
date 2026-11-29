/**
 * Static verification of workflow role presets vs hardcoded gates / queues.
 * Does not mutate data. Exit 1 on mismatch.
 */
const db = require('../config/database');
const { getAllWorkflowPresets, getSeedPayloadForRole } = require('../config/workflowRolePresets');

const { ROLE_QUEUE_STATUSES } = require('../config/roleQueueStatuses');

const STATUS_UPDATE_ALLOW = {
  credit_manager: ['submitted', 'under_review', 'pending_pd', 'recommended', 'rejected', 'pending_eligibility'],
  underwriter: ['submitted', 'under_review', 'pending_pd', 'pending_eligibility', 'recommended', 'approved', 'rejected', 'offer_sent'],
};

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function main() {
  console.log('🔍 Verifying workflow role presets...\n');

  const presets = getAllWorkflowPresets();
  assert(presets.find((p) => p.role_code === 'operations_manager')?.display_name === 'Operations Manager', 'operations_manager display name');
  assert(presets.find((p) => p.role_code === 'operations_manager')?.primary_flow, 'operations_manager primary');
  assert(presets.find((p) => p.role_code === 'operations')?.selectable === false, 'legacy operations not selectable');
  assert(presets.find((p) => p.role_code === 'credit_manager')?.primary_flow, 'credit_manager primary');
  assert(presets.find((p) => p.role_code === 'underwriter')?.primary_flow, 'underwriter primary');
  assert(!presets.find((p) => p.role_code === 'operations')?.primary_flow, 'legacy operations not primary');

  for (const p of presets) {
    const seed = getSeedPayloadForRole(p.role_code);
    assert(seed.permissions.length > 0, `${p.role_code} has permissions`);
    if (p.role_code !== 'super_admin' && p.role_code !== 'org_admin') {
      assert(seed.status_access.length > 0, `${p.role_code} has status access`);
    }
    // Queue statuses should be visible for primary roles
    const queue = ROLE_QUEUE_STATUSES[p.role_code];
    if (queue) {
      for (const st of queue) {
        const row = seed.status_access.find((s) => s.status_code === st);
        assert(row && row.can_view, `${p.role_code} can view queue status ${st}`);
      }
    }
  }

  // Credit manager must NOT get offer_sent update; underwriter must get it
  const cm = getSeedPayloadForRole('credit_manager');
  const uw = getSeedPayloadForRole('underwriter');
  const ops = getSeedPayloadForRole('operations');
  assert(cm.status_access.find((s) => s.status_code === 'draft' && s.can_view && !s.can_update), 'CM can view draft (view-only)');
  assert(!cm.status_access.find((s) => s.status_code === 'offer_sent' && s.can_update), 'CM cannot update offer_sent');
  assert(uw.status_access.find((s) => s.status_code === 'offer_sent' && s.can_update), 'UW can update offer_sent');
  assert(ops.status_access.find((s) => s.status_code === 'payment_pending' && s.can_update), 'Ops can update payment_pending');
  assert(!ops.permissions.find((p) => p.permission_code === 'case.actions' && p.can_edit), 'Ops should not edit case.actions');
  assert(cm.permissions.find((p) => p.permission_code === 'case.actions' && p.can_edit), 'CM can edit case.actions');
  assert(uw.permissions.find((p) => p.permission_code === 'case.actions' && p.can_edit), 'UW can edit case.actions');

  // DB check
  const roles = await db.queryAll(
    'SELECT id, role_code, role_name FROM tbl_roles WHERE is_active = 1 ORDER BY id'
  );
  console.log('Database roles:');
  for (const r of roles) {
    const pc = await db.count('tbl_role_permissions', 'role_id = ?', [r.id]);
    const sc = await db.count('tbl_role_status_access', 'role_id = ?', [r.id]);
    console.log(`  ${r.role_code.padEnd(22)} ${String(r.role_name).padEnd(28)} perms=${pc} statuses=${sc}`);
    if (['telecaller', 'credit_manager', 'underwriter', 'operations', 'operations_manager', 'collection_manager', 'collection_executive', 'org_admin', 'super_admin'].includes(r.role_code)) {
      assert(pc > 0, `${r.role_code} DB permissions seeded`);
    }
  }

  const opsRow = roles.find((r) => r.role_code === 'operations_manager');
  assert(opsRow && opsRow.role_name === 'Operations Manager', 'DB operations_manager is Operations Manager');

  const legacyOps = await db.query(
    "SELECT role_name, is_active FROM tbl_roles WHERE role_code = 'operations' LIMIT 1"
  );
  if (legacyOps) {
    assert(Number(legacyOps.is_active) === 0, 'legacy operations role is inactive');
  }

  console.log('\nHardcoded status-update allow lists (adminLoanService):');
  console.log(STATUS_UPDATE_ALLOW);
  console.log('\n✅ Workflow role verification passed.');
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Verification failed:', err.message);
  process.exit(1);
});
