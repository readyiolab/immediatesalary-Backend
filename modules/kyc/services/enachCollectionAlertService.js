const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { getDbTimestamp } = require('../../../utils/common/helpers');

async function findOpenAlert(repaymentId, alertType) {
  return db.select(
    TABLES.ENACH_COLLECTION_ALERTS,
    '*',
    'repayment_id = ? AND alert_type = ? AND status IN (?, ?) ORDER BY id DESC LIMIT 1',
    [repaymentId, alertType, 'open', 'acknowledged']
  );
}

/**
 * Create duplicate-payment / over-collection alert when EMI is paid while EBDR presentment is open.
 * Idempotent per open alert of the same type.
 */
async function raiseDuplicatePaymentRisk(repayment, meta = {}) {
  if (!repayment?.id) return null;
  const existing = await findOpenAlert(repayment.id, 'duplicate_payment_risk');
  if (existing) return existing;

  const amount = meta.amount != null ? Number(meta.amount) : Number(repayment.amount || 0);
  const notes =
    meta.notes ||
    'Customer payment recorded while an eNACH presentment is still pending bank confirmation. ' +
      'Easebuzz presentment recall is not available — monitor bank outcome and use ledger adjustment if over-collected.';

  let insertId = null;
  try {
    const res = await db.insert(TABLES.ENACH_COLLECTION_ALERTS, {
      repayment_id: repayment.id,
      loan_application_id: repayment.loan_application_id,
      alert_type: 'duplicate_payment_risk',
      status: 'open',
      amount,
      notes,
      created_by: meta.adminId || null,
      created_at: getDbTimestamp(),
      updated_at: getDbTimestamp(),
    });
    insertId = res?.insertId || null;
  } catch (err) {
    console.warn('[EnachAlerts] raiseDuplicatePaymentRisk failed:', err.message);
    return null;
  }

  try {
    const eventService = require('../../../services/audit/eventService');
    await eventService.recordEvent({
      eventType: 'ENACH_DUPLICATE_PAYMENT_ALERT',
      targetTable: TABLES.ENACH_COLLECTION_ALERTS,
      targetId: insertId,
      userId: repayment.user_id,
      adminId: meta.adminId || null,
      payload: {
        repaymentId: repayment.id,
        loanApplicationId: repayment.loan_application_id,
        transactionId: repayment.transaction_id,
        amount,
        source: meta.source || null,
      },
    });
  } catch (_) {}

  try {
    const socketService = require('../../../services/realtime/socketService');
    socketService.broadcast('ENACH_COLLECTION_ALERT', {
      type: 'duplicate_payment_risk',
      repaymentId: repayment.id,
      loanApplicationId: repayment.loan_application_id,
      amount,
      alertId: insertId,
    });
  } catch (_) {}

  return insertId ? { id: insertId } : null;
}

/**
 * Call after any successful non-eNACH payment path when an EBDR presentment was outstanding.
 * Status may already be `paid`; detect via EBDR marker (not cleared on manual pay).
 */
async function checkPayAfterPresentment(repaymentId, meta = {}) {
  if (meta.source === 'easebuzz_enach') return null;
  const { presentmentLooksFailed } = require('./enachEligibilityService');
  const repayment = await db.select(TABLES.REPAYMENTS, '*', 'id = ?', [repaymentId]);
  if (!repayment) return null;
  const ebdrTagged = String(repayment.transaction_id || '').startsWith('EBDR');
  if (!ebdrTagged) return null;
  if (presentmentLooksFailed(repayment)) return null;

  return raiseDuplicatePaymentRisk(repayment, {
    ...meta,
    notes:
      meta.notes ||
      `Payment via ${meta.source || 'manual/gateway'} recorded while EBDR presentment ` +
        `${repayment.transaction_id || ''} was outstanding. Cancellation is not supported — monitor for duplicate debit.`,
  });
}

async function listAlerts({ status = 'open', limit = 50, offset = 0 } = {}) {
  const params = [];
  let where = '1=1';
  if (status && status !== 'all') {
    where += ' AND a.status = ?';
    params.push(status);
  }
  params.push(Number(limit) || 50, Number(offset) || 0);
  return db.queryAll(
    `SELECT a.*, r.emi_number, r.due_date, r.amount AS emi_amount, r.transaction_id,
            la.loan_account_number, la.lead_id, up.full_name AS customer_name
     FROM ${TABLES.ENACH_COLLECTION_ALERTS} a
     LEFT JOIN ${TABLES.REPAYMENTS} r ON r.id = a.repayment_id
     LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = a.loan_application_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = r.user_id
     WHERE ${where}
     ORDER BY a.id DESC
     LIMIT ? OFFSET ?`,
    params
  );
}

async function countOpenAlerts() {
  const row = await db.query(
    `SELECT COUNT(*) AS cnt FROM ${TABLES.ENACH_COLLECTION_ALERTS} WHERE status = 'open'`
  );
  return Number(row?.cnt || 0);
}

async function updateAlertStatus(alertId, { status, notes, adminId, ledgerAdjustmentId } = {}) {
  const alert = await db.select(TABLES.ENACH_COLLECTION_ALERTS, '*', 'id = ?', [alertId]);
  if (!alert) throw new Error('Alert not found');
  const next = String(status || '').toLowerCase();
  if (!['acknowledged', 'resolved', 'open'].includes(next)) {
    throw new Error('status must be open, acknowledged, or resolved');
  }
  const patch = {
    status: next,
    updated_at: getDbTimestamp(),
  };
  if (notes != null) patch.notes = String(notes).slice(0, 4000);
  if (ledgerAdjustmentId) patch.ledger_adjustment_id = String(ledgerAdjustmentId).slice(0, 100);
  if (next === 'acknowledged') {
    patch.acknowledged_by = adminId || null;
    patch.acknowledged_at = getDbTimestamp();
  }
  if (next === 'resolved') {
    patch.resolved_by = adminId || null;
    patch.resolved_at = getDbTimestamp();
  }
  await db.update(TABLES.ENACH_COLLECTION_ALERTS, patch, 'id = ?', [alertId]);

  try {
    const eventService = require('../../../services/audit/eventService');
    await eventService.recordEvent({
      eventType: 'ENACH_COLLECTION_ALERT_UPDATED',
      targetTable: TABLES.ENACH_COLLECTION_ALERTS,
      targetId: alertId,
      adminId: adminId || null,
      payload: { status: next, ledgerAdjustmentId: ledgerAdjustmentId || null },
    });
  } catch (_) {}

  return db.select(TABLES.ENACH_COLLECTION_ALERTS, '*', 'id = ?', [alertId]);
}

module.exports = {
  raiseDuplicatePaymentRisk,
  checkPayAfterPresentment,
  listAlerts,
  countOpenAlerts,
  updateAlertStatus,
  findOpenAlert,
};
