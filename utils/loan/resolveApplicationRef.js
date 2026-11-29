const db = require('../../config/database');

const LOAN_APPLICATIONS = 'tbl_loan_applications';

/** In-process cache — avoids MySQL RTT on warm case-detail section GETs */
const REF_L1 = new Map();
const REF_L1_TTL_MS = 300000;
const REF_L1_MAX = 2000;

function l1Get(raw) {
  const entry = REF_L1.get(raw);
  if (!entry) return null;
  if (Date.now() - entry.ts > REF_L1_TTL_MS) {
    REF_L1.delete(raw);
    return null;
  }
  return entry.id;
}

function l1Set(raw, id) {
  if (REF_L1.has(raw)) REF_L1.delete(raw);
  REF_L1.set(raw, { id, ts: Date.now() });
  while (REF_L1.size > REF_L1_MAX) {
    const oldest = REF_L1.keys().next().value;
    REF_L1.delete(oldest);
  }
  const idKey = String(id);
  if (idKey !== raw) {
    if (REF_L1.has(idKey)) REF_L1.delete(idKey);
    REF_L1.set(idKey, { id, ts: Date.now() });
  }
}

function invalidateApplicationRefCache(refOrId) {
  if (refOrId == null || refOrId === '') return;
  const key = String(refOrId).trim();
  REF_L1.delete(key);
}

/**
 * Resolve public application ref (lead_id, LAN, or legacy numeric id) to internal id.
 */
async function resolveApplicationRef(ref) {
  const raw = String(ref || '').trim();
  if (!raw) throw new Error('Application not found');

  const cached = l1Get(raw);
  if (cached != null) return cached;

  if (/^\d+$/.test(raw)) {
    const row = await db.select(LOAN_APPLICATIONS, 'id', 'id = ?', [raw]);
    if (row) {
      l1Set(raw, row.id);
      return row.id;
    }
  }

  const upper = raw.toUpperCase();
  const [byLead, byLan] = await Promise.all([
    db.select(LOAN_APPLICATIONS, 'id', 'lead_id = ?', [upper]),
    db.select(LOAN_APPLICATIONS, 'id', 'loan_account_number = ?', [upper]),
  ]);

  const hit = byLead || byLan;
  if (hit) {
    l1Set(raw, hit.id);
    return hit.id;
  }

  throw new Error('Application not found');
}

module.exports = {
  resolveApplicationRef,
  invalidateApplicationRefCache,
};
