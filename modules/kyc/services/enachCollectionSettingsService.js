const db = require('../../../config/database');
const TABLES = require('../../../config/tables');

const IST_OFFSET_MS = 330 * 60 * 1000;

const DEFAULTS = {
  setting_key: 'default',
  collection_mode: 'hybrid',
  auto_enabled: 1,
  manual_enabled: 1,
  cutoff_morning: '07:00',
  cutoff_evening: '20:00',
  advance_window_working_days: 2,
  max_presentation_amount: null,
};

const VALID_MODES = new Set(['automatic', 'manual', 'hybrid']);
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function normalizeRow(row) {
  const src = row || DEFAULTS;
  return {
    id: src.id || null,
    setting_key: src.setting_key || 'default',
    collection_mode: VALID_MODES.has(src.collection_mode) ? src.collection_mode : 'hybrid',
    auto_enabled: Number(src.auto_enabled) !== 0,
    manual_enabled: Number(src.manual_enabled) !== 0,
    cutoff_morning: TIME_RE.test(src.cutoff_morning) ? src.cutoff_morning : DEFAULTS.cutoff_morning,
    cutoff_evening: TIME_RE.test(src.cutoff_evening) ? src.cutoff_evening : DEFAULTS.cutoff_evening,
    advance_window_working_days: Math.max(0, Number(src.advance_window_working_days) || 2),
    max_presentation_amount:
      src.max_presentation_amount == null || src.max_presentation_amount === ''
        ? null
        : Math.max(0, Number(src.max_presentation_amount)),
    updated_by: src.updated_by || null,
    updated_at: src.updated_at || null,
  };
}

async function ensureDefaults() {
  const existing = await db.select(
    TABLES.ENACH_COLLECTION_SETTINGS,
    '*',
    'setting_key = ?',
    ['default']
  );
  if (existing) return normalizeRow(existing);
  try {
    await db.insert(TABLES.ENACH_COLLECTION_SETTINGS, {
      ...DEFAULTS,
      created_at: new Date(),
      updated_at: new Date(),
    });
  } catch (err) {
    if (!String(err.message || '').includes('Duplicate')) {
      console.warn('[EnachCollectionSettings] ensureDefaults insert:', err.message);
    }
  }
  const row = await db.select(
    TABLES.ENACH_COLLECTION_SETTINGS,
    '*',
    'setting_key = ?',
    ['default']
  );
  return normalizeRow(row);
}

async function getSettings() {
  try {
    return await ensureDefaults();
  } catch (err) {
    console.warn('[EnachCollectionSettings] getSettings fallback:', err.message);
    return normalizeRow(null);
  }
}

async function updateSettings(patch = {}, adminId = null) {
  const current = await getSettings();
  const next = { ...current };

  if (patch.collection_mode != null) {
    const mode = String(patch.collection_mode).toLowerCase();
    if (!VALID_MODES.has(mode)) {
      throw Object.assign(new Error('collection_mode must be automatic, manual, or hybrid'), {
        code: 'INVALID_MODE',
      });
    }
    next.collection_mode = mode;
  }
  if (patch.auto_enabled != null) next.auto_enabled = Boolean(patch.auto_enabled);
  if (patch.manual_enabled != null) next.manual_enabled = Boolean(patch.manual_enabled);
  if (patch.cutoff_morning != null) {
    if (!TIME_RE.test(String(patch.cutoff_morning))) {
      throw Object.assign(new Error('cutoff_morning must be HH:MM (24h IST)'), { code: 'INVALID_CUTOFF' });
    }
    next.cutoff_morning = String(patch.cutoff_morning);
  }
  if (patch.cutoff_evening != null) {
    if (!TIME_RE.test(String(patch.cutoff_evening))) {
      throw Object.assign(new Error('cutoff_evening must be HH:MM (24h IST)'), { code: 'INVALID_CUTOFF' });
    }
    next.cutoff_evening = String(patch.cutoff_evening);
  }
  if (patch.advance_window_working_days != null) {
    next.advance_window_working_days = Math.max(0, Math.min(10, Number(patch.advance_window_working_days) || 0));
  }
  if (patch.max_presentation_amount !== undefined) {
    if (patch.max_presentation_amount === null || patch.max_presentation_amount === '') {
      next.max_presentation_amount = null;
    } else {
      next.max_presentation_amount = Math.max(0, Number(patch.max_presentation_amount));
    }
  }

  const updateRow = {
    collection_mode: next.collection_mode,
    auto_enabled: next.auto_enabled ? 1 : 0,
    manual_enabled: next.manual_enabled ? 1 : 0,
    cutoff_morning: next.cutoff_morning,
    cutoff_evening: next.cutoff_evening,
    advance_window_working_days: next.advance_window_working_days,
    max_presentation_amount: next.max_presentation_amount,
    updated_by: adminId || null,
    updated_at: new Date(),
  };

  if (current.id) {
    await db.update(TABLES.ENACH_COLLECTION_SETTINGS, updateRow, 'id = ?', [current.id]);
  } else {
    await db.insert(TABLES.ENACH_COLLECTION_SETTINGS, {
      setting_key: 'default',
      ...updateRow,
      created_at: new Date(),
    });
  }

  return getSettings();
}

/**
 * True when IST clock is within morning window (00:00–cutoff_morning inclusive end)
 * or evening window (cutoff_evening–23:59).
 * Morning window = from midnight up to and including morning cutoff minute.
 * Evening window = from evening cutoff through end of day.
 */
function indiaClockHHMM(now = new Date()) {
  const shifted = new Date((now instanceof Date ? now : new Date(now)).getTime() + IST_OFFSET_MS);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function isWithinCutoffWindow(settings, now = null) {
  const hhmm = indiaClockHHMM(now || new Date());
  const morning = settings.cutoff_morning || DEFAULTS.cutoff_morning;
  const evening = settings.cutoff_evening || DEFAULTS.cutoff_evening;
  return hhmm <= morning || hhmm >= evening;
}

function canAutoPresent(settings) {
  if (!settings) return false;
  if (!settings.auto_enabled) return false;
  if (settings.collection_mode === 'manual') return false;
  return true;
}

function canManualPresent(settings) {
  if (!settings) return true;
  return Boolean(settings.manual_enabled);
}

module.exports = {
  DEFAULTS,
  getSettings,
  updateSettings,
  isWithinCutoffWindow,
  canAutoPresent,
  canManualPresent,
  normalizeRow,
};
