const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const defaultMappings = require('../config/defaultCodeMappings');

const TABLE = 'tbl_cibil_code_mappings';

let cache = null;
let cacheAt = 0;
const CACHE_MS = 60_000;

async function loadAll() {
  if (cache && Date.now() - cacheAt < CACHE_MS) return cache;
  const byType = {};
  try {
    const rows = await db.queryAll(
      `SELECT mapping_type, los_code, cibil_code FROM ${TABLE} WHERE is_active = 1`
    );
    for (const row of rows || []) {
      const t = String(row.mapping_type || '').toLowerCase();
      if (!byType[t]) byType[t] = {};
      byType[t][String(row.los_code)] = String(row.cibil_code);
      byType[t][String(row.los_code).toLowerCase()] = String(row.cibil_code);
      byType[t][String(row.los_code).toUpperCase()] = String(row.cibil_code);
    }
  } catch (err) {
    // Table may not exist until migration 132 — silent fallback to defaults
    if (!/doesn't exist|ER_NO_SUCH_TABLE/i.test(err.message || '')) {
      console.warn('[cibil] code mapping table unavailable, using defaults:', err.message);
    }
  }

  // Merge defaults under DB values
  for (const [type, map] of Object.entries(defaultMappings)) {
    const key = type.toLowerCase();
    byType[key] = { ...map, ...(byType[key] || {}) };
  }

  cache = byType;
  cacheAt = Date.now();
  return cache;
}

function clearCache() {
  cache = null;
  cacheAt = 0;
}

async function mapCode(mappingType, losCode, fallback = '') {
  if (losCode === null || losCode === undefined || String(losCode).trim() === '') {
    return fallback;
  }
  const all = await loadAll();
  const typeMap = all[String(mappingType).toLowerCase()] || {};
  const raw = String(losCode).trim();
  return (
    typeMap[raw] ||
    typeMap[raw.toLowerCase()] ||
    typeMap[raw.toUpperCase()] ||
    fallback
  );
}

async function mapGender(losGender) {
  return mapCode('gender', losGender, '');
}

async function mapState(stateName) {
  if (!stateName) return '';
  const normalized = String(stateName).trim().toUpperCase().replace(/\s+/g, ' ');
  return mapCode('state', normalized, '');
}

async function listByType(mappingType) {
  const all = await loadAll();
  return all[String(mappingType).toLowerCase()] || {};
}

module.exports = {
  TABLE,
  TABLES_REF: TABLES,
  loadAll,
  clearCache,
  mapCode,
  mapGender,
  mapState,
  listByType,
};
