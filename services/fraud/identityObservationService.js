/**
 * Record and query identity fingerprints for scalable duplicate matching.
 * Batch peer lookups + idempotent observation upserts for high volume.
 */
const crypto = require('crypto');
const db = require('../../config/database');
const TABLES = require('../../config/tables');
const { bankFingerprint, normalizeAccountNumber } = require('../../utils/fraud/bankFingerprint');
const identityMatchCache = require('./identityMatchCache');

const USER_OBS_CAP = Math.max(20, parseInt(process.env.FRAUD_USER_OBS_CAP || '80', 10) || 80);
const BATCH_PEER_LIMIT = Math.max(50, parseInt(process.env.FRAUD_BATCH_PEER_LIMIT || '200', 10) || 200);

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function normalizePan(pan) {
  return String(pan || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeMobile(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function normalizeUan(uan) {
  return String(uan || '').replace(/\D/g, '');
}

function maskHint(idType, raw) {
  const s = String(raw || '');
  if (!s) return null;
  if (idType === 'pan') return s.length >= 4 ? `****${s.slice(-4)}` : '****';
  if (idType === 'mobile' || idType === 'reference_mobile') {
    return s.length >= 4 ? `******${s.slice(-4)}` : '******';
  }
  if (idType === 'bank') return s.length >= 4 ? `****${s.slice(-4)}` : '****';
  if (idType === 'email') {
    const [u, d] = s.split('@');
    if (!d) return '***';
    return `${(u || '').slice(0, 1)}***@${d}`;
  }
  if (idType === 'aadhaar') return s.length >= 4 ? `XXXX-XXXX-${s.slice(-4)}` : 'XXXX';
  if (idType === 'uan') return s.length >= 4 ? `********${s.slice(-4)}` : '********';
  return s.slice(0, 2) + '***';
}

function fingerprintFor(idType, rawValue, bankMeta = {}) {
  if (idType === 'bank') {
    return bankFingerprint(bankMeta) || (normalizeAccountNumber(rawValue) ? sha256(`ACCT|${normalizeAccountNumber(rawValue)}`) : null);
  }
  if (idType === 'pan') {
    const pan = normalizePan(rawValue);
    return pan.length >= 10 ? sha256(`PAN|${pan}`) : null;
  }
  if (idType === 'mobile' || idType === 'reference_mobile') {
    const m = normalizeMobile(rawValue);
    return m ? sha256(`MOB|${m}`) : null;
  }
  if (idType === 'email') {
    const e = normalizeEmail(rawValue);
    return e.includes('@') ? sha256(`EMAIL|${e}`) : null;
  }
  if (idType === 'aadhaar') {
    const d = String(rawValue || '').replace(/\D/g, '');
    if (d.length === 12) return sha256(`AADHAAR|${d}`);
    if (/^[a-f0-9]{64}$/i.test(String(rawValue || ''))) return String(rawValue).toLowerCase();
    return null;
  }
  if (idType === 'uan') {
    const u = normalizeUan(rawValue);
    return u.length === 12 ? sha256(`UAN|${u}`) : null;
  }
  return null;
}

/** SQL shape used by batch peer lookup — exported for EXPLAIN / contract tests. */
function buildBatchPeerSql(pairCount) {
  const n = Math.max(1, Number(pairCount) || 1);
  const tuples = Array.from({ length: n }, () => '(?, ?)').join(', ');
  return {
    sql: `SELECT o.user_id, o.loan_application_id, o.id_type, o.fingerprint, o.source,
              o.raw_value_masked, o.observed_at,
              la.lead_id, la.application_status, la.rejection_reason,
              up.full_name, u.customer_code
       FROM ${TABLES.IDENTITY_OBSERVATIONS} o
       LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = o.loan_application_id
       LEFT JOIN ${TABLES.USERS} u ON u.id = o.user_id
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = o.user_id
       WHERE (o.id_type, o.fingerprint) IN (${tuples})
         AND o.user_id != ?
       ORDER BY o.id DESC
       LIMIT ?`,
    paramSlots: n * 2 + 2,
  };
}

async function upsertFingerprint(idType, fingerprint, displayHint) {
  if (!fingerprint) return;
  try {
    await db.query(
      `INSERT INTO ${TABLES.IDENTITY_FINGERPRINTS}
         (id_type, fingerprint, display_hint, observation_count)
       VALUES (?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE
         last_seen_at = CURRENT_TIMESTAMP,
         observation_count = observation_count + 1,
         display_hint = COALESCE(VALUES(display_hint), display_hint)`,
      [idType, fingerprint, displayHint || null]
    );
  } catch (err) {
    if (err?.code !== 'ER_NO_SUCH_TABLE') {
      console.warn('[IdentityObs] upsertFingerprint:', err.message);
    }
  }
}

/**
 * Record one observation (idempotent via uk_obs_user_type_fp_app after migration 182).
 */
async function recordObservation({
  userId,
  loanApplicationId = null,
  idType,
  rawValue,
  source = 'application',
  bankMeta = null,
}) {
  const fingerprint = fingerprintFor(idType, rawValue, bankMeta || {});
  if (!fingerprint || !userId) return null;
  const masked = maskHint(idType, rawValue);
  await upsertFingerprint(idType, fingerprint, masked);
  try {
    await db.query(
      `INSERT INTO ${TABLES.IDENTITY_OBSERVATIONS}
         (user_id, loan_application_id, id_type, fingerprint, raw_value_masked, source)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         observed_at = CURRENT_TIMESTAMP,
         source = VALUES(source),
         raw_value_masked = COALESCE(VALUES(raw_value_masked), raw_value_masked)`,
      [
        userId,
        loanApplicationId || null,
        idType,
        fingerprint,
        masked,
        String(source || 'application').slice(0, 40),
      ]
    );
    await identityMatchCache.invalidate(idType, fingerprint);
    await identityMatchCache.invalidateMemo(userId);
    return { fingerprint, idType };
  } catch (err) {
    // Pre-migration 182: unique key missing — fall back to plain insert once
    if (err?.code === 'ER_DUP_ENTRY') {
      await identityMatchCache.invalidate(idType, fingerprint);
      return { fingerprint, idType };
    }
    if (err?.code === 'ER_BAD_FIELD_ERROR' || err?.message?.includes('loan_application_id_key')) {
      try {
        await db.insert(TABLES.IDENTITY_OBSERVATIONS, {
          user_id: userId,
          loan_application_id: loanApplicationId || null,
          id_type: idType,
          fingerprint,
          raw_value_masked: masked,
          source: String(source || 'application').slice(0, 40),
        });
        await identityMatchCache.invalidate(idType, fingerprint);
        await identityMatchCache.invalidateMemo(userId);
        return { fingerprint, idType };
      } catch (e2) {
        if (e2?.code !== 'ER_NO_SUCH_TABLE') {
          console.warn('[IdentityObs] recordObservation fallback:', e2.message);
        }
        return null;
      }
    }
    if (err?.code !== 'ER_NO_SUCH_TABLE') {
      console.warn('[IdentityObs] recordObservation:', err.message);
    }
    return null;
  }
}

/**
 * Snapshot current application identity into observations (submit / bank / KYC).
 * Parallel upserts; returns recorded fingerprint pairs for caller batching.
 */
async function recordApplicationIdentitySnapshot(userId, loanApplicationId) {
  if (!userId) return { recorded: 0, pairs: [] };
  const pairs = [];

  try {
    const [user, profile, bank, ekyc, uanRow, refs] = await Promise.all([
      db.select(TABLES.USERS, 'id, mobile, email, aadhaar_hash', 'id = ?', [userId]),
      db.select(TABLES.USER_PROFILES, 'pancard, mobile, personal_email, alternate_mobile, full_name', 'user_id = ?', [userId]),
      db.select(
        TABLES.DISBURSAL_BANK_DETAILS,
        'account_number, ifsc_code, account_fingerprint, bank_name',
        'user_id = ? AND is_primary = 1',
        [userId]
      ),
      db.select(TABLES.EKYC_VERIFICATIONS, 'aadhaar_number_masked', 'user_id = ? ORDER BY id DESC LIMIT 1', [userId]).catch(() => null),
      db
        .query(
          `SELECT uan FROM tbl_uan_verifications WHERE user_id = ? AND status = 'success' ORDER BY id DESC LIMIT 1`,
          [userId]
        )
        .catch(() => null),
      db
        .queryAll(
          `SELECT reference_name, reference_mobile FROM ${TABLES.REFERENCE_DETAILS}
           WHERE user_id = ? ORDER BY id DESC LIMIT 4`,
          [userId]
        )
        .catch(() => []),
    ]);

    const jobs = [];
    const queue = (args) => {
      jobs.push(
        recordObservation({ ...args, userId, loanApplicationId }).then((r) => {
          if (r?.fingerprint) pairs.push({ idType: r.idType || args.idType, fingerprint: r.fingerprint });
          return r;
        })
      );
    };

    if (profile?.pancard) {
      queue({ idType: 'pan', rawValue: profile.pancard, source: 'application' });
    }
    const mobiles = [user?.mobile, profile?.mobile, profile?.alternate_mobile].filter(Boolean);
    for (const m of mobiles) {
      queue({ idType: 'mobile', rawValue: m, source: 'application' });
    }
    const emails = [user?.email, profile?.personal_email].filter(Boolean);
    for (const e of emails) {
      queue({ idType: 'email', rawValue: e, source: 'application' });
    }
    if (user?.aadhaar_hash) {
      queue({ idType: 'aadhaar', rawValue: user.aadhaar_hash, source: 'aadhaar' });
    } else if (ekyc?.aadhaar_number_masked) {
      // cannot fingerprint masked aadhaar alone
    }
    if (bank?.account_number) {
      queue({
        idType: 'bank',
        rawValue: bank.account_number,
        source: 'bank',
        bankMeta: bank,
      });
    }
    if (uanRow?.uan) {
      queue({ idType: 'uan', rawValue: uanRow.uan, source: 'uan' });
    }
    for (const ref of refs || []) {
      if (ref.reference_mobile) {
        queue({ idType: 'reference_mobile', rawValue: ref.reference_mobile, source: 'reference' });
      }
    }

    const results = await Promise.all(jobs);
    const recorded = results.filter(Boolean).length;
    return { recorded, pairs, profileName: profile?.full_name || null };
  } catch (err) {
    console.warn('[IdentityObs] recordApplicationIdentitySnapshot:', err.message);
    return { recorded: 0, pairs };
  }
}

/**
 * Find other users/apps sharing this fingerprint. Indexed lookup.
 */
async function findPeersByFingerprint(idType, fingerprint, { excludeUserId, limit = 30 } = {}) {
  if (!fingerprint) return [];
  const cached = await identityMatchCache.getPeers(idType, fingerprint);
  if (cached) {
    return cached
      .filter((p) => p.user_id !== excludeUserId)
      .slice(0, Math.min(100, limit));
  }
  try {
    const rows = await db.queryAll(
      `SELECT o.user_id, o.loan_application_id, o.id_type, o.fingerprint, o.source,
              o.raw_value_masked, o.observed_at,
              la.lead_id, la.application_status, la.rejection_reason,
              up.full_name, u.customer_code
       FROM ${TABLES.IDENTITY_OBSERVATIONS} o
       LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = o.loan_application_id
       LEFT JOIN ${TABLES.USERS} u ON u.id = o.user_id
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = o.user_id
       WHERE o.id_type = ? AND o.fingerprint = ?
         AND o.user_id != ?
       ORDER BY o.id DESC
       LIMIT ?`,
      [idType, fingerprint, excludeUserId || 0, Math.min(100, limit)]
    );
    const list = rows || [];
    await identityMatchCache.setPeers(idType, fingerprint, list);
    return list;
  } catch (err) {
    if (err?.code === 'ER_NO_SUCH_TABLE') return [];
    console.warn('[IdentityObs] findPeersByFingerprint:', err.message);
    return [];
  }
}

/**
 * Batch peer lookup for many (id_type, fingerprint) pairs — typically 1 query.
 */
async function findPeersByFingerprintsBatch(pairs, { excludeUserId, limit = BATCH_PEER_LIMIT } = {}) {
  const unique = [];
  const seen = new Set();
  for (const p of pairs || []) {
    const idType = p.idType || p.id_type;
    const fingerprint = p.fingerprint;
    if (!idType || !fingerprint) continue;
    const key = `${idType}:${fingerprint}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ idType, fingerprint });
  }
  if (!unique.length) return [];

  const byKey = new Map();
  const misses = [];

  await Promise.all(
    unique.map(async (p) => {
      const cached = await identityMatchCache.getPeers(p.idType, p.fingerprint);
      if (cached) {
        byKey.set(`${p.idType}:${p.fingerprint}`, cached.filter((r) => r.user_id !== excludeUserId));
      } else {
        misses.push(p);
      }
    })
  );

  if (misses.length) {
    try {
      const { sql } = buildBatchPeerSql(misses.length);
      const params = [];
      for (const m of misses) {
        params.push(m.idType, m.fingerprint);
      }
      params.push(excludeUserId || 0);
      params.push(Math.min(500, limit));
      const rows = (await db.queryAll(sql, params)) || [];

      const grouped = new Map();
      for (const m of misses) grouped.set(`${m.idType}:${m.fingerprint}`, []);
      for (const row of rows) {
        const key = `${row.id_type}:${row.fingerprint}`;
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(row);
      }
      await Promise.all(
        [...grouped.entries()].map(async ([key, list]) => {
          const sep = key.indexOf(':');
          const idType = key.slice(0, sep);
          const fingerprint = key.slice(sep + 1);
          byKey.set(key, list);
          await identityMatchCache.setPeers(idType, fingerprint, list);
        })
      );
    } catch (err) {
      if (err?.code !== 'ER_NO_SUCH_TABLE') {
        console.warn('[IdentityObs] findPeersByFingerprintsBatch:', err.message);
      }
      // Fallback: sequential single lookups for misses
      for (const m of misses) {
        const list = await findPeersByFingerprint(m.idType, m.fingerprint, {
          excludeUserId,
          limit: 25,
        });
        byKey.set(`${m.idType}:${m.fingerprint}`, list);
      }
    }
  }

  const out = [];
  for (const p of unique) {
    const list = byKey.get(`${p.idType}:${p.fingerprint}`) || [];
    for (const row of list) out.push(row);
  }
  return out;
}

function emptyMatchMap() {
  return {
    bank: [],
    pan: [],
    mobile: [],
    email: [],
    aadhaar: [],
    uan: [],
    reference_mobile: [],
  };
}

/**
 * Build match evidence map for fraud evaluate (batched).
 */
async function collectIdentityMatches(userId, loanApplicationId) {
  const matches = emptyMatchMap();
  if (!userId) return matches;

  const memo = await identityMatchCache.getMemoMatches(userId);
  if (memo && typeof memo === 'object') {
    return { ...emptyMatchMap(), ...memo };
  }

  const types = Object.keys(matches);
  const latest = await db
    .queryAll(
      `SELECT id_type, fingerprint FROM ${TABLES.IDENTITY_OBSERVATIONS}
       WHERE user_id = ? AND id_type IN (${types.map(() => '?').join(',')})
       ORDER BY id DESC
       LIMIT ?`,
      [userId, ...types, USER_OBS_CAP]
    )
    .catch(() => []);

  const pairs = [];
  const seen = new Set();
  for (const row of latest || []) {
    const key = `${row.id_type}:${row.fingerprint}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ idType: row.id_type, fingerprint: row.fingerprint });
  }

  if (!pairs.length) return matches;

  const peers = await findPeersByFingerprintsBatch(pairs, {
    excludeUserId: userId,
    limit: BATCH_PEER_LIMIT,
  });

  for (const p of peers) {
    const t = p.id_type;
    if (!matches[t]) continue;
    matches[t].push(p);
  }

  // Cap per type for scoring / UI
  for (const t of types) {
    matches[t] = (matches[t] || []).slice(0, 25);
  }

  await identityMatchCache.setMemoMatches(userId, matches);
  return matches;
}

/**
 * Name / employer potential matches — evidence only, never auto-fraud.
 */
function normalizePersonName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function namesLikelyMatch(a, b) {
  const na = normalizePersonName(a);
  const nb = normalizePersonName(b);
  if (!na || !nb || na.length < 3 || nb.length < 3) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  const ta = na.split(' ').filter(Boolean);
  const tb = nb.split(' ').filter(Boolean);
  if (ta[0] && tb[0] && ta[0] === tb[0] && ta.length > 1 && tb.length > 1) {
    const lastA = ta[ta.length - 1];
    const lastB = tb[tb.length - 1];
    if (lastA === lastB) return true;
  }
  return false;
}

/**
 * From identity peer rows + optional employer strings, build potential (non-scored) matches.
 */
function buildPotentialIdentityMatches({ myName, myEmployer, identityMatches } = {}) {
  const out = [];
  const seen = new Set();
  const map = identityMatches || {};
  for (const [idType, peers] of Object.entries(map)) {
    for (const p of peers || []) {
      const peerName = p.full_name || null;
      if (!namesLikelyMatch(myName, peerName)) continue;
      const key = `${idType}:${p.user_id}:${p.lead_id || p.loan_application_id || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        kind: 'name_with_shared_identifier',
        id_type: idType,
        user_id: p.user_id,
        lead_id: p.lead_id || null,
        loan_application_id: p.loan_application_id || null,
        peer_name: peerName,
        my_name: myName || null,
        employer_hint: myEmployer || null,
        confidence: 'potential',
      });
    }
  }
  return out.slice(0, 20);
}

module.exports = {
  sha256,
  normalizePan,
  normalizeMobile,
  normalizeEmail,
  fingerprintFor,
  recordObservation,
  recordApplicationIdentitySnapshot,
  findPeersByFingerprint,
  findPeersByFingerprintsBatch,
  collectIdentityMatches,
  buildBatchPeerSql,
  buildPotentialIdentityMatches,
  namesLikelyMatch,
  normalizePersonName,
  maskHint,
  USER_OBS_CAP,
  BATCH_PEER_LIMIT,
};
