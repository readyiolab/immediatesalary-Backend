const path = require('path');
const fs = require('fs');
const db = require('../../../config/database');
const { BreConfigSchema } = require('../config/breConfigSchema');

const CONFIG_TABLE = 'tbl_bre_partner_config';
const DEFAULT_CONFIG_PATH = path.join(__dirname, '../config/defaultBreConfig.json');
const RULES_DIR = path.join(__dirname, '../config');

let _rulesCache = null;
let _rulesCacheKey = null;

function loadDefaultFileConfig() {
  const raw = fs.readFileSync(DEFAULT_CONFIG_PATH, 'utf8');
  return attachRulePack(BreConfigSchema.parse(JSON.parse(raw)));
}

function loadCreditDecisionRules(rulePackName) {
  const fileName = rulePackName || 'creditDecisionRules.json';
  const cacheKey = fileName;
  if (_rulesCache && _rulesCacheKey === cacheKey) {
    return _rulesCache;
  }
  const rulesPath = path.join(RULES_DIR, fileName);
  const raw = fs.readFileSync(rulesPath, 'utf8');
  _rulesCache = JSON.parse(raw);
  _rulesCacheKey = cacheKey;
  return _rulesCache;
}

function attachRulePack(config) {
  const rulePackName = config.rule_pack || 'creditDecisionRules.json';
  const rulePack = loadCreditDecisionRules(rulePackName);
  return {
    ...config,
    rulePack,
    rule_pack_version: rulePack?.meta?.version || null,
  };
}

async function loadBreConfig(nbfcId) {
  const targetId = nbfcId || process.env.NBFC_PARTNER_ID || 'LENDIGO_MICROCARE';

  try {
    const row = await db.query(
      `SELECT config_json, version FROM ${CONFIG_TABLE}
       WHERE nbfc_id = ? AND is_active = 1
       ORDER BY effective_from DESC, id DESC
       LIMIT 1`,
      [targetId]
    );
    if (row?.config_json) {
      const parsed = typeof row.config_json === 'object'
        ? row.config_json
        : JSON.parse(row.config_json);
      const config = BreConfigSchema.parse(parsed);
      if (config.nbfc_id !== targetId) {
        throw new Error(`Config mismatch: expected ${targetId}, got ${config.nbfc_id}`);
      }
      return attachRulePack({ ...config, _source: 'database', _version: row.version });
    }
  } catch (err) {
    if (!err.message?.includes("doesn't exist")) {
      console.warn('[breConfigService] DB load failed, using file default:', err.message);
    }
  }

  const fileConfig = loadDefaultFileConfig();
  if (fileConfig.nbfc_id !== targetId && targetId !== 'LENDIGO_MICROCARE') {
    console.warn(`[breConfigService] Using file config for ${fileConfig.nbfc_id}, requested ${targetId}`);
  }
  return { ...fileConfig, _source: 'file', _version: fileConfig.version };
}

module.exports = {
  loadBreConfig,
  loadDefaultFileConfig,
  loadCreditDecisionRules,
  attachRulePack,
  CONFIG_TABLE,
};
