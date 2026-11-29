const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { permissionService } = require('../../admin/services/roles/permissionService');

const DEFAULTS = Object.freeze({
  softBackdateDays: 30,
  hardBackdateDays: 365,
  managerApproveMaxAmount: 500000,
  managerApproveMaxBackdateDays: 30,
});

const SETTING_KEYS = Object.freeze({
  softBackdateDays: 'collection.soft_backdate_days',
  hardBackdateDays: 'collection.hard_backdate_days',
  managerApproveMaxAmount: 'collection.manager_approve_max_amount',
  managerApproveMaxBackdateDays: 'collection.manager_approve_max_backdate_days',
});

let cache = { loadedAt: 0, value: null };
const CACHE_TTL_MS = 60_000;

function toPositiveInt(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function toPositiveNumber(value, fallback) {
  const n = parseFloat(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

async function loadSettingsFromDb() {
  try {
    const keys = Object.values(SETTING_KEYS);
    const placeholders = keys.map(() => '?').join(',');
    const rows = await db.queryAll(
      `SELECT setting_key, setting_value
       FROM ${TABLES.SETTINGS}
       WHERE setting_key IN (${placeholders})`,
      keys
    );
    const map = Object.fromEntries((rows || []).map((r) => [r.setting_key, r.setting_value]));
    return {
      softBackdateDays: toPositiveInt(map[SETTING_KEYS.softBackdateDays], DEFAULTS.softBackdateDays),
      hardBackdateDays: toPositiveInt(map[SETTING_KEYS.hardBackdateDays], DEFAULTS.hardBackdateDays),
      managerApproveMaxAmount: toPositiveNumber(
        map[SETTING_KEYS.managerApproveMaxAmount],
        DEFAULTS.managerApproveMaxAmount
      ),
      managerApproveMaxBackdateDays: toPositiveInt(
        map[SETTING_KEYS.managerApproveMaxBackdateDays],
        DEFAULTS.managerApproveMaxBackdateDays
      ),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

async function getCollectionPaymentPolicy({ force = false } = {}) {
  const now = Date.now();
  if (!force && cache.value && now - cache.loadedAt < CACHE_TTL_MS) {
    return cache.value;
  }
  const value = await loadSettingsFromDb();
  cache = { loadedAt: now, value };
  return value;
}

function clearCollectionPaymentPolicyCache() {
  cache = { loadedAt: 0, value: null };
}

/**
 * system.payment_dates_block: when granted, the admin cannot choose a past payment date.
 */
async function adminHasPaymentDatesBlocked(adminId) {
  if (!adminId) return false;
  try {
    const result = await permissionService.getEffectivePermissionsForAdmin(adminId);
    const row = (result.permissions || []).find((p) => p.permission_code === 'system.payment_dates_block');
    return Boolean(row && (Number(row.can_view) || Number(row.can_edit) || Number(row.can_create)));
  } catch {
    return false;
  }
}

function computeBackdateDays(collectionDate, today) {
  const start = String(collectionDate || '').slice(0, 10);
  const end = String(today || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return 0;
  const days = Math.floor(
    (Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86400000
  );
  return Math.max(0, days);
}

function requiresElevatedApproval({ amount, backdateDays, policy }) {
  const cfg = policy || DEFAULTS;
  if (backdateDays > cfg.managerApproveMaxBackdateDays) return true;
  if (Number(amount) > Number(cfg.managerApproveMaxAmount)) return true;
  return false;
}

module.exports = {
  DEFAULTS,
  SETTING_KEYS,
  getCollectionPaymentPolicy,
  clearCollectionPaymentPolicyCache,
  adminHasPaymentDatesBlocked,
  computeBackdateDays,
  requiresElevatedApproval,
};
