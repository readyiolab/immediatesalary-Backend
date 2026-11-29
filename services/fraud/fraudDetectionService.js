/**
 * Centralized Fraud Detection Engine.
 * Evaluates at journey hooks; persists assessments; never auto-CONFIRMs on IP/device alone.
 */
const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');
const TABLES = require('../../config/tables');
const { bankFingerprint } = require('../../utils/fraud/bankFingerprint');
const distributedLock = require('../../utils/infra/distributedLock');

const HOLD_ENABLED = String(process.env.FRAUD_ENGINE_HOLDS_ENABLED || 'true').toLowerCase() !== 'false';

const WEIGHTS = {
  LINKAGE_PAN_ACTIVE: 70,
  LINKAGE_PAN_ANY: 30,
  LINKAGE_BANK_ACTIVE: 70,
  LINKAGE_BANK_ANY: 45,
  LINKAGE_BANK_IDENTITY_DRIFT: 75,
  LINKAGE_MOBILE_ANY: 40,
  LINKAGE_EMAIL_ANY: 25,
  LINKAGE_AADHAAR_ANY: 80,
  LINKAGE_UAN_ANY: 55,
  LINKAGE_REF_MOBILE_ANY: 30,
  MULTI_PAN_BUREAU: 45,
  DOB_MISMATCH: 40,
  MULTI_PHONE_BUREAU: 25,
  MULTI_EMAIL_BUREAU: 20,
  MULTI_NAME_BUREAU: 15,
  BLACKLIST: 80,
  PENNY_NAME_LOW: 25,
  MANUAL_BANK_VERIFY: 15,
  ASSIST_ESIGN_CONTEXT: 10,
  DEVICE_CLUSTER: 20,
  IP_CLUSTER: 15,
  VELOCITY: 12,
  DOCUMENT_HASH_COLLISION: 35,
  RELOAN_DOC_REUSE: 10,
  BANK_MANDATE_DRIFT: 70,
  STAFF_OVERRIDE: 12,
};

const OPEN_APP_STATUSES = [
  'draft',
  'submitted',
  'under_review',
  'credit_review',
  'underwriter_review',
  'approved',
  'offer_sent',
  'offer_accepted',
  'video_pending',
  'esign_pending',
  'esign_completed',
  'mandate_pending',
  'payment_pending',
  'disbursed',
];

function clampScore(n) {
  return Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
}

function bandFromScore(score, { forceBlock = false } = {}) {
  if (forceBlock) return 'CONFIRMED';
  if (score >= 70) return 'HIGH';
  if (score >= 40) return 'MEDIUM';
  return 'LOW';
}

function decisionFromBand(band) {
  if (band === 'CONFIRMED') return 'BLOCK';
  if (band === 'HIGH') return HOLD_ENABLED ? 'HOLD' : 'STEP_UP';
  if (band === 'MEDIUM') return 'STEP_UP';
  return 'CONTINUE';
}

function normalizePan(pan) {
  return String(pan || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function uniqueBureauPhones(list) {
  const seen = new Set();
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const digits = String(v || '').replace(/\D/g, '');
    const phone = digits.length >= 10 ? digits.slice(-10) : '';
    if (!phone || seen.has(phone)) continue;
    seen.add(phone);
    out.push(phone);
  }
  return out;
}

function uniqueBureauEmails(list) {
  const seen = new Set();
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const email = String(v || '').trim().toLowerCase();
    if (!email || !email.includes('@')) continue;
    if (email === 'na' || email.startsWith('nomail@')) continue;
    if (seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}

function uniqueBureauNames(list) {
  const seen = new Set();
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const name = String(v || '')
      .trim()
      .replace(/\s+/g, ' ')
      .toUpperCase();
    if (!name || name.length < 2 || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function uniqueBureauPans(list) {
  const seen = new Set();
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const pan = normalizePan(v);
    if (!pan || pan.length < 10 || seen.has(pan)) continue;
    seen.add(pan);
    out.push(pan);
  }
  return out;
}

async function findPanPeers(userId, pancard) {
  const pan = normalizePan(pancard);
  if (!pan || pan.length < 10) return [];
  return db.queryAll(
    `SELECT up.user_id
     FROM ${TABLES.USER_PROFILES} up
     WHERE UPPER(REPLACE(up.pancard, ' ', '')) = ? AND up.user_id != ?
     LIMIT 20`,
    [pan, userId]
  );
}

async function findBankPeers(userId, fingerprint) {
  if (!fingerprint) return [];
  const byFp = await db.queryAll(
    `SELECT user_id FROM ${TABLES.DISBURSAL_BANK_DETAILS}
     WHERE account_fingerprint = ? AND user_id != ?
     LIMIT 20`,
    [fingerprint, userId]
  ).catch(() => []);
  if (byFp?.length) return byFp;

  // Fallback when fingerprint column not yet backfilled: match normalized digits + IFSC via app-layer later
  return [];
}

/** Any historical loan for peers (including rejected / closed) — never active-only. */
async function peerHasAnyHistoricalLoan(peerUserIds) {
  if (!peerUserIds?.length) return [];
  const placeholders = peerUserIds.map(() => '?').join(',');
  const rows = await db.queryAll(
    `SELECT id, lead_id, application_status, rejection_reason, user_id
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE user_id IN (${placeholders})
     ORDER BY id DESC
     LIMIT 40`,
    peerUserIds
  );
  return rows || [];
}

/**
 * Resolve peer user_ids → loan LANs with customer display fields (for UI + assessments).
 */
async function resolveLinkedLoansForPeerIds(peerUserIds, { limit = 40 } = {}) {
  const ids = [...new Set((peerUserIds || []).map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0))];
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  try {
    const rows = await db.queryAll(
      `SELECT la.id, la.lead_id, la.application_status, la.rejection_reason, la.user_id,
              up.full_name, u.customer_code, u.mobile
       FROM ${TABLES.LOAN_APPLICATIONS} la
       LEFT JOIN ${TABLES.USERS} u ON u.id = la.user_id
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
       WHERE la.user_id IN (${placeholders})
       ORDER BY la.id DESC
       LIMIT ?`,
      [...ids, Math.min(100, limit)]
    );
    return (rows || []).map((a) => ({
      loan_application_id: a.id,
      lead_id: a.lead_id || null,
      application_status: a.application_status || null,
      rejection_reason: a.rejection_reason || null,
      user_id: a.user_id || null,
      full_name: a.full_name || null,
      customer_code: a.customer_code || null,
      mobile: a.mobile || null,
    }));
  } catch (err) {
    console.warn('[FraudDetection] resolveLinkedLoansForPeerIds:', err.message);
    return summarizePeerApps(await peerHasAnyHistoricalLoan(ids));
  }
}

function parseJsonField(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/** Build matchingApps for peer ids; never leave linkage rules without LAN evidence when peers exist. */
async function buildMatchingAppsForPeers(peerIds, fallbackPeerRows = []) {
  const ids = [...new Set((peerIds || []).filter(Boolean))];
  if (!ids.length) {
    return (fallbackPeerRows || [])
      .filter((p) => p.loan_application_id || p.lead_id)
      .slice(0, 15)
      .map((p) => ({
        loan_application_id: p.loan_application_id,
        lead_id: p.lead_id,
        application_status: p.application_status,
        rejection_reason: p.rejection_reason,
        user_id: p.user_id,
        full_name: p.full_name,
        customer_code: p.customer_code,
      }));
  }
  const resolved = await resolveLinkedLoansForPeerIds(ids);
  if (resolved.length) return resolved.slice(0, 15);
  return (fallbackPeerRows || [])
    .filter((p) => p.loan_application_id || p.lead_id)
    .slice(0, 15)
    .map((p) => ({
      loan_application_id: p.loan_application_id,
      lead_id: p.lead_id,
      application_status: p.application_status,
      rejection_reason: p.rejection_reason,
      user_id: p.user_id,
      full_name: p.full_name,
      customer_code: p.customer_code,
    }));
}

async function peerHasActiveOrDisbursedLoan(peerUserIds) {
  if (!peerUserIds.length) return false;
  const placeholders = peerUserIds.map(() => '?').join(',');
  const rows = await db.queryAll(
    `SELECT id FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE user_id IN (${placeholders})
       AND application_status IN (${OPEN_APP_STATUSES.map(() => '?').join(',')})
     LIMIT 1`,
    [...peerUserIds, ...OPEN_APP_STATUSES]
  );
  return Boolean(rows?.length);
}

async function blacklistHit({ pancard, mobile }) {
  const checks = [];
  const pan = normalizePan(pancard);
  if (pan) {
    // Live schema uses pan_card / mobile (migration 046); also try identifier_* shape if present.
    checks.push(
      db.select(TABLES.BLACKLISTED_CUSTOMERS, 'id', 'pan_card = ?', [pan]).catch(() => null)
    );
    checks.push(
      db
        .select(TABLES.BLACKLISTED_CUSTOMERS, 'id', 'identifier_type = ? AND identifier_value = ? AND is_active = 1', [
          'pan',
          pan,
        ])
        .catch(() => null)
    );
  }
  if (mobile) {
    const last10 = String(mobile).replace(/\D/g, '').slice(-10);
    if (last10) {
      checks.push(db.select(TABLES.BLACKLISTED_CUSTOMERS, 'id', 'mobile = ?', [last10]).catch(() => null));
      checks.push(
        db
          .select(TABLES.BLACKLISTED_CUSTOMERS, 'id', 'identifier_type = ? AND identifier_value = ? AND is_active = 1', [
            'mobile',
            last10,
          ])
          .catch(() => null)
      );
    }
  }
  const results = await Promise.all(checks);
  return results.some(Boolean);
}

function summarizePeerApps(apps) {
  return (apps || []).slice(0, 15).map((a) => ({
    loan_application_id: a.id,
    lead_id: a.lead_id || null,
    application_status: a.application_status || null,
    rejection_reason: a.rejection_reason || null,
    user_id: a.user_id || null,
  }));
}

/**
 * Evaluate fraud signals for a journey stage.
 * Coalesces concurrent evaluate calls for the same user/app/stage (in-process + Redis lock).
 * @returns {{ riskScore, band, decision, reasonCodes, triggeredRules, assessmentId, isHold, isBlock }}
 */
async function evaluate(opts = {}) {
  const userId = opts.userId;
  const loanApplicationId = opts.loanApplicationId || null;
  const stage = opts.stage || 'manual';
  const coalesceKey = `fraud:eval:${userId || 0}:${loanApplicationId || 0}:${stage}`;
  const lockResource = coalesceKey;
  let lockToken = null;

  try {
    lockToken = await distributedLock.acquireLock(lockResource, 10000);
  } catch {
    lockToken = null;
  }

  const run = () => evaluateCore(opts);

  try {
    if (lockToken) {
      return await distributedLock.coalesce(coalesceKey, run, 12000).catch(() => run());
    }
    return await distributedLock.coalesce(coalesceKey, run, 12000).catch(() => run());
  } finally {
    if (lockToken) {
      await distributedLock.releaseLock(lockResource, lockToken).catch(() => {});
    }
  }
}

async function evaluateCore({
  userId,
  loanApplicationId = null,
  stage = 'manual',
  context = {},
} = {}) {
  const reasonCodes = [];
  const triggeredRules = [];
  let score = 0;
  let forceBlock = false;
  let potentialIdentityMatches = [];

  // Idempotency: reuse very recent assessment for same stage (concurrent double-submit)
  if (loanApplicationId && stage) {
    try {
      const recent = await db.queryAll(
        `SELECT id, risk_score, band, decision, reason_codes, triggered_rules
         FROM ${TABLES.FRAUD_ASSESSMENTS}
         WHERE loan_application_id = ? AND stage = ?
           AND created_at > DATE_SUB(NOW(), INTERVAL 8 SECOND)
         ORDER BY id DESC LIMIT 1`,
        [loanApplicationId, stage]
      );
      if (recent?.[0]) {
        const row = recent[0];
        let codes = row.reason_codes;
        let rules = row.triggered_rules;
        try {
          if (typeof codes === 'string') codes = JSON.parse(codes);
        } catch {
          codes = [];
        }
        try {
          if (typeof rules === 'string') rules = JSON.parse(rules);
        } catch {
          rules = [];
        }
        return {
          riskScore: Number(row.risk_score) || 0,
          band: row.band,
          decision: row.decision,
          reasonCodes: Array.isArray(codes) ? codes : [],
          triggeredRules: Array.isArray(rules) ? rules : [],
          assessmentId: row.id,
          isHold: row.decision === 'HOLD',
          isBlock: row.decision === 'BLOCK',
          isFraud: row.decision === 'HOLD' || row.decision === 'BLOCK' || row.band === 'HIGH',
          reason: (Array.isArray(codes) ? codes.join(', ') : null) || null,
          reused: true,
        };
      }
    } catch {
      // ignore — proceed with fresh evaluate
    }
  }

  const app = loanApplicationId
    ? await db.select(
        TABLES.LOAN_APPLICATIONS,
        'id, user_id, device_id, ip_address, is_fraud_flag, application_status, mandate_status',
        'id = ?',
        [loanApplicationId]
      )
    : null;

  const profile =
    context.profile ||
    (userId
      ? await db.select(TABLES.USER_PROFILES, 'pancard, pancard_verified, mobile, full_name', 'user_id = ?', [userId])
      : null);

  const bank =
    context.bank ||
    (userId
      ? await db.select(
          TABLES.DISBURSAL_BANK_DETAILS,
          'id, user_id, account_number, ifsc_code, account_fingerprint, is_verified, is_manual_verified, penny_drop_status, fuzzy_match_score',
          'user_id = ? AND is_primary = 1',
          [userId]
        )
      : null);

  const fp = context.bankFingerprint || bankFingerprint(bank || {}) || bank?.account_fingerprint || null;

  // Blacklist
  if (await blacklistHit({ pancard: profile?.pancard, mobile: profile?.mobile || context.mobile })) {
    score += WEIGHTS.BLACKLIST;
    reasonCodes.push('BLACKLIST_HIT');
    triggeredRules.push({ rule: 'BLACKLIST', weight: WEIGHTS.BLACKLIST });
    forceBlock = true;
  }

  const matchEvidence = {
    matchingLans: [],
    identityMatches: {},
  };

  // Register identity first (atomic upserts), then batch peer lookup — avoids N+1 and races
  try {
    const identityObservationService = require('./identityObservationService');
    if (loanApplicationId || userId) {
      await identityObservationService.recordApplicationIdentitySnapshot(userId, loanApplicationId);
    }
    const idMatches = await identityObservationService.collectIdentityMatches(userId, loanApplicationId);
    matchEvidence.identityMatches = idMatches;

    const pushPeerApps = (peers) => {
      const apps = (peers || [])
        .filter((p) => p.loan_application_id || p.lead_id)
        .slice(0, 15)
        .map((p) => ({
          loan_application_id: p.loan_application_id,
          lead_id: p.lead_id,
          application_status: p.application_status,
          rejection_reason: p.rejection_reason,
          user_id: p.user_id,
          full_name: p.full_name,
          customer_code: p.customer_code,
        }));
      matchEvidence.matchingLans.push(...apps);
      return apps;
    };

    // PAN — prefer fingerprint peers (indexed); fallback to profile scan only if empty
    let panScored = false;
    const panPeersObs = idMatches.pan || [];
    if (panPeersObs.length) {
      const peerIds = [...new Set(panPeersObs.map((p) => p.user_id).filter(Boolean))];
      const active = await peerHasActiveOrDisbursedLoan(peerIds);
      const w = active ? WEIGHTS.LINKAGE_PAN_ACTIVE : WEIGHTS.LINKAGE_PAN_ANY;
      score += w;
      reasonCodes.push(active ? 'PAN_LINKAGE_ACTIVE_LOAN' : 'PAN_LINKAGE');
      const apps = await buildMatchingAppsForPeers(peerIds, panPeersObs);
      matchEvidence.matchingLans.push(...apps);
      triggeredRules.push({
        rule: active ? 'LINKAGE_PAN_ACTIVE' : 'LINKAGE_PAN_ANY',
        weight: w,
        peerIds,
        matchingApps: apps,
      });
      panScored = true;
    } else if (profile?.pancard) {
      const peers = await findPanPeers(userId, profile.pancard);
      if (peers.length) {
        const peerIds = peers.map((p) => p.user_id);
        const active = await peerHasActiveOrDisbursedLoan(peerIds);
        const w = active ? WEIGHTS.LINKAGE_PAN_ACTIVE : WEIGHTS.LINKAGE_PAN_ANY;
        score += w;
        reasonCodes.push(active ? 'PAN_LINKAGE_ACTIVE_LOAN' : 'PAN_LINKAGE');
        const apps = await buildMatchingAppsForPeers(peerIds, []);
        matchEvidence.matchingLans.push(...apps);
        triggeredRules.push({
          rule: active ? 'LINKAGE_PAN_ACTIVE' : 'LINKAGE_PAN_ANY',
          weight: w,
          peerIds,
          matchingApps: apps,
        });
        panScored = true;
      }
    }

    // Bank — prefer observation fingerprints; fallback to disbursal_bank fingerprint / account+ifsc
    let bankScored = false;
    const bankPeersObs = idMatches.bank || [];
    let bankPeerIds = [...new Set(bankPeersObs.map((p) => p.user_id).filter(Boolean))];
    if (!bankPeerIds.length && fp) {
      let peers = await findBankPeers(userId, fp);
      if (!peers.length && bank?.account_number && bank?.ifsc_code) {
        peers = await db
          .queryAll(
            `SELECT user_id FROM ${TABLES.DISBURSAL_BANK_DETAILS}
             WHERE account_number = ? AND UPPER(ifsc_code) = ? AND user_id != ?
             LIMIT 20`,
            [String(bank.account_number).replace(/\s+/g, ''), String(bank.ifsc_code).toUpperCase(), userId]
          )
          .catch(() => []);
      }
      bankPeerIds = (peers || []).map((p) => p.user_id).filter(Boolean);
    }
    if (bankPeerIds.length) {
      const [active, identityDrift] = await Promise.all([
        peerHasActiveOrDisbursedLoan(bankPeerIds),
        db
          .queryAll(
            `SELECT up.user_id, up.pancard, up.full_name, u.mobile
             FROM ${TABLES.USER_PROFILES} up
             JOIN ${TABLES.USERS} u ON u.id = up.user_id
             WHERE up.user_id IN (${bankPeerIds.map(() => '?').join(',')})`,
            bankPeerIds
          )
          .catch(() => []),
      ]);
      const myPan = normalizePan(profile?.pancard);
      const drifted = (identityDrift || []).some((p) => {
        const peerPan = normalizePan(p.pancard);
        return (
          (peerPan && myPan && peerPan !== myPan) ||
          (p.mobile &&
            profile?.mobile &&
            String(p.mobile).slice(-10) !== String(profile.mobile).replace(/\D/g, '').slice(-10))
        );
      });
      const w = drifted
        ? WEIGHTS.LINKAGE_BANK_IDENTITY_DRIFT
        : active
          ? WEIGHTS.LINKAGE_BANK_ACTIVE
          : WEIGHTS.LINKAGE_BANK_ANY;
      score += w;
      reasonCodes.push(
        drifted ? 'BANK_LINKAGE_IDENTITY_DRIFT' : active ? 'BANK_LINKAGE_ACTIVE_LOAN' : 'BANK_LINKAGE'
      );
      const apps = await buildMatchingAppsForPeers(bankPeerIds, bankPeersObs);
      matchEvidence.matchingLans.push(...apps);
      triggeredRules.push({
        rule: drifted ? 'LINKAGE_BANK_IDENTITY_DRIFT' : active ? 'LINKAGE_BANK_ACTIVE' : 'LINKAGE_BANK_ANY',
        weight: w,
        peerIds: bankPeerIds,
        matchingApps: apps,
        identityDrift: Boolean(drifted),
      });
      bankScored = true;
    }

    const addIdRule = (key, weight, code) => {
      const peers = idMatches[key] || [];
      if (!peers.length) return;
      const peerIds = [...new Set(peers.map((p) => p.user_id).filter(Boolean))];
      score += weight;
      reasonCodes.push(code);
      const apps = pushPeerApps(peers);
      triggeredRules.push({ rule: code, weight, peerIds, matchingApps: apps });
    };

    // pan/bank already scored above — do not double-count
    void panScored;
    void bankScored;
    addIdRule('mobile', WEIGHTS.LINKAGE_MOBILE_ANY, 'MOBILE_LINKAGE');
    addIdRule('email', WEIGHTS.LINKAGE_EMAIL_ANY, 'EMAIL_LINKAGE');
    addIdRule('aadhaar', WEIGHTS.LINKAGE_AADHAAR_ANY, 'AADHAAR_LINKAGE');
    addIdRule('uan', WEIGHTS.LINKAGE_UAN_ANY, 'UAN_LINKAGE');
    addIdRule('reference_mobile', WEIGHTS.LINKAGE_REF_MOBILE_ANY, 'REFERENCE_MOBILE_LINKAGE');

    potentialIdentityMatches = identityObservationService.buildPotentialIdentityMatches({
      myName: profile?.full_name || context.fullName || null,
      myEmployer: context.employerName || null,
      identityMatches: idMatches,
    });
  } catch (err) {
    console.warn('[FraudDetection] identity matches:', err.message);
  }

  // Bureau identity variations (from CRIF context / Check again payload)
  const bureauPans = uniqueBureauPans(context.bureauPans);
  const bureauDobs = Array.isArray(context.bureauDobs)
    ? [...new Set(context.bureauDobs.map((d) => String(d || '').trim()).filter(Boolean))]
    : [];
  const bureauPhones = uniqueBureauPhones(context.bureauPhones);
  const bureauEmails = uniqueBureauEmails(context.bureauEmails);
  const bureauNames = uniqueBureauNames(context.bureauNames);
  const bureauVariationSummary = {
    panCount: bureauPans.length,
    dobCount: bureauDobs.length,
    phoneCount: bureauPhones.length,
    emailCount: bureauEmails.length,
    nameCount: bureauNames.length,
    pans: bureauPans.slice(0, 12),
    phones: bureauPhones.slice(0, 12),
    emails: bureauEmails.slice(0, 12),
    names: bureauNames.slice(0, 12),
  };

  let bureauPhoneMatchingApps = [];
  if (bureauPhones.length && userId) {
    try {
      const identityObservationService = require('./identityObservationService');
      const pairs = bureauPhones
        .map((phone) => ({
          idType: 'mobile',
          fingerprint: identityObservationService.fingerprintFor('mobile', phone),
        }))
        .filter((p) => p.fingerprint);
      if (pairs.length) {
        const peers = await identityObservationService.findPeersByFingerprintsBatch(pairs, {
          excludeUserId: userId,
          limit: 80,
        });
        const peerIds = [...new Set((peers || []).map((p) => p.user_id).filter(Boolean))];
        if (peerIds.length) {
          bureauPhoneMatchingApps = await buildMatchingAppsForPeers(peerIds, peers);
          matchEvidence.matchingLans.push(...bureauPhoneMatchingApps);
          matchEvidence.identityMatches = {
            ...matchEvidence.identityMatches,
            bureau_mobile: peers || [],
          };
          if (!reasonCodes.includes('MOBILE_LINKAGE')) {
            score += WEIGHTS.LINKAGE_MOBILE_ANY;
            reasonCodes.push('MOBILE_LINKAGE');
            triggeredRules.push({
              rule: 'MOBILE_LINKAGE',
              weight: WEIGHTS.LINKAGE_MOBILE_ANY,
              peerIds,
              matchingApps: bureauPhoneMatchingApps,
              source: 'bureau_phone',
            });
          } else {
            const existing = triggeredRules.find((r) => r.rule === 'MOBILE_LINKAGE');
            if (existing) {
              const merged = [...(existing.matchingApps || []), ...bureauPhoneMatchingApps];
              const seen = new Set();
              existing.matchingApps = merged.filter((m) => {
                const key = m.lead_id || m.loan_application_id;
                if (!key || seen.has(key)) return false;
                seen.add(key);
                return true;
              });
              existing.peerIds = [...new Set([...(existing.peerIds || []), ...peerIds])];
              existing.source = existing.source || 'bureau_phone';
            }
          }
        }
      }
    } catch (err) {
      console.warn('[FraudDetection] bureau phone peers:', err.message);
    }
  }

  if (context.dualPan || bureauPans.length >= 2) {
    score += WEIGHTS.MULTI_PAN_BUREAU;
    reasonCodes.push('MULTI_PAN_BUREAU');
    triggeredRules.push({
      rule: 'MULTI_PAN_BUREAU',
      weight: WEIGHTS.MULTI_PAN_BUREAU,
      pans: bureauPans,
    });
  }
  if (context.dobMismatch || bureauDobs.length >= 2) {
    score += WEIGHTS.DOB_MISMATCH;
    reasonCodes.push('DOB_MISMATCH');
    triggeredRules.push({
      rule: 'DOB_MISMATCH',
      weight: WEIGHTS.DOB_MISMATCH,
      dobs: bureauDobs,
      aadhaarDob: context.aadhaarDob || null,
    });
  }
  if (context.multiPhone || bureauPhones.length >= 3) {
    score += WEIGHTS.MULTI_PHONE_BUREAU;
    reasonCodes.push('MULTI_PHONE_BUREAU');
    triggeredRules.push({
      rule: 'MULTI_PHONE_BUREAU',
      weight: WEIGHTS.MULTI_PHONE_BUREAU,
      phones: bureauPhones,
      matchingApps: bureauPhoneMatchingApps,
    });
  }
  if (context.multiEmail || bureauEmails.length >= 3) {
    score += WEIGHTS.MULTI_EMAIL_BUREAU;
    reasonCodes.push('MULTI_EMAIL_BUREAU');
    triggeredRules.push({
      rule: 'MULTI_EMAIL_BUREAU',
      weight: WEIGHTS.MULTI_EMAIL_BUREAU,
      emails: bureauEmails,
    });
  }
  if (context.multiName || bureauNames.length >= 3) {
    score += WEIGHTS.MULTI_NAME_BUREAU;
    reasonCodes.push('MULTI_NAME_BUREAU');
    triggeredRules.push({
      rule: 'MULTI_NAME_BUREAU',
      weight: WEIGHTS.MULTI_NAME_BUREAU,
      names: bureauNames,
    });
  }

  // Penny name match
  const fuzzy = context.fuzzyMatchScore != null ? Number(context.fuzzyMatchScore) : Number(bank?.fuzzy_match_score);
  if (Number.isFinite(fuzzy) && fuzzy > 0 && fuzzy < 70) {
    score += WEIGHTS.PENNY_NAME_LOW;
    reasonCodes.push('PENNY_NAME_MISMATCH');
    triggeredRules.push({ rule: 'PENNY_NAME_LOW', weight: WEIGHTS.PENNY_NAME_LOW, fuzzy });
  }

  if (Number(bank?.is_manual_verified) === 1 && String(bank?.penny_drop_status || '').toLowerCase() !== 'success') {
    score += WEIGHTS.MANUAL_BANK_VERIFY;
    reasonCodes.push('MANUAL_BANK_VERIFY');
    triggeredRules.push({ rule: 'MANUAL_BANK_VERIFY', weight: WEIGHTS.MANUAL_BANK_VERIFY });
  }

  if (context.manualBankVerify) {
    score += WEIGHTS.MANUAL_BANK_VERIFY;
    reasonCodes.push('MANUAL_BANK_VERIFY');
    triggeredRules.push({ rule: 'MANUAL_BANK_VERIFY', weight: WEIGHTS.MANUAL_BANK_VERIFY });
  }

  if (context.staffOverride) {
    score += WEIGHTS.STAFF_OVERRIDE;
    reasonCodes.push('STAFF_OVERRIDE');
    triggeredRules.push({ rule: 'STAFF_OVERRIDE', weight: WEIGHTS.STAFF_OVERRIDE });
  }

  if (context.bankMandateDrift) {
    score += WEIGHTS.BANK_MANDATE_DRIFT;
    reasonCodes.push('BANK_MANDATE_DRIFT');
    triggeredRules.push({ rule: 'BANK_MANDATE_DRIFT', weight: WEIGHTS.BANK_MANDATE_DRIFT });
  }

  if (context.documentHashCollision) {
    score += WEIGHTS.DOCUMENT_HASH_COLLISION;
    reasonCodes.push('DOCUMENT_HASH_COLLISION');
    triggeredRules.push({ rule: 'DOCUMENT_HASH_COLLISION', weight: WEIGHTS.DOCUMENT_HASH_COLLISION });
  }

  if (context.reloanDocReuse) {
    score += WEIGHTS.RELOAN_DOC_REUSE;
    reasonCodes.push('RELOAN_DOC_REUSE');
    triggeredRules.push({ rule: 'RELOAN_DOC_REUSE', weight: WEIGHTS.RELOAN_DOC_REUSE });
  }

  // Device / IP — capped contributors only (never alone → CONFIRMED); run counts in parallel
  // Note: missing device_id is not scored (frontend often does not send it yet).
  const deviceId = context.deviceId || app?.device_id;
  const ipAddress = context.ipAddress || app?.ip_address;

  if (loanApplicationId && (deviceId || ipAddress)) {
    const [deviceCount, ipCount] = await Promise.all([
      deviceId
        ? db
            .count(
              TABLES.LOAN_APPLICATIONS,
              'device_id = ? AND id != ? AND created_at > DATE_SUB(NOW(), INTERVAL 30 DAY)',
              [deviceId, loanApplicationId]
            )
            .catch(() => 0)
        : Promise.resolve(0),
      ipAddress
        ? db
            .count(
              TABLES.LOAN_APPLICATIONS,
              'ip_address = ? AND id != ? AND created_at > DATE_SUB(NOW(), INTERVAL 30 DAY)',
              [ipAddress, loanApplicationId]
            )
            .catch(() => 0)
        : Promise.resolve(0),
    ]);
    if (deviceId && deviceCount >= 5) {
      score += WEIGHTS.DEVICE_CLUSTER;
      reasonCodes.push('DEVICE_CLUSTER');
      triggeredRules.push({ rule: 'DEVICE_CLUSTER', weight: WEIGHTS.DEVICE_CLUSTER, deviceCount });
    }
    if (ipAddress && ipCount >= 10) {
      score += WEIGHTS.IP_CLUSTER;
      reasonCodes.push('IP_CLUSTER');
      triggeredRules.push({ rule: 'IP_CLUSTER', weight: WEIGHTS.IP_CLUSTER, ipCount });
    }
  }

  if (context.velocityExceeded) {
    score += WEIGHTS.VELOCITY;
    reasonCodes.push('VELOCITY');
    triggeredRules.push({ rule: 'VELOCITY', weight: WEIGHTS.VELOCITY });
  }

  // Legacy flag still open
  if (Number(app?.is_fraud_flag) === 1 && !context.ignoreLegacyFlag) {
    score = Math.max(score, 70);
    reasonCodes.push('LEGACY_FRAUD_FLAG');
    triggeredRules.push({ rule: 'LEGACY_FRAUD_FLAG', weight: 70 });
  }

  const riskScore = clampScore(score);
  // Device/IP alone must never yield CONFIRMED
  const onlyWeakSignals =
    triggeredRules.length > 0 &&
    triggeredRules.every((r) => ['DEVICE_CLUSTER', 'IP_CLUSTER'].includes(r.rule));
  const band = onlyWeakSignals
    ? bandFromScore(Math.min(riskScore, 55))
    : bandFromScore(riskScore, { forceBlock });
  const decision = decisionFromBand(band);

  const assessmentId = await persistAssessment({
    userId,
    loanApplicationId,
    stage,
    riskScore,
    band,
    decision,
    reasonCodes,
    triggeredRules,
    details: {
      fingerprint: fp ? `${String(fp).slice(0, 12)}…` : null,
      contextKeys: Object.keys(context || {}),
      matchingLans: (matchEvidence.matchingLans || [])
        .filter((x, i, arr) => {
          const key = x.lead_id || x.loan_application_id;
          if (!key) return false;
          return (
            arr.findIndex((y) => (y.lead_id || y.loan_application_id) === key) === i
          );
        })
        .slice(0, 20),
      identityMatchCounts: Object.fromEntries(
        Object.entries(matchEvidence.identityMatches || {}).map(([k, v]) => [k, (v || []).length])
      ),
      bureauVariationSummary,
      // Fuzzy / name potential matches — evidence only; not scored as automatic fraud
      potentialIdentityMatches: (potentialIdentityMatches || []).slice(0, 20),
    },
  });

  if (loanApplicationId && (decision === 'HOLD' || decision === 'BLOCK' || band === 'HIGH')) {
    await db
      .update(
        TABLES.LOAN_APPLICATIONS,
        {
          is_fraud_flag: 1,
          updated_at: new Date(),
        },
        'id = ?',
        [loanApplicationId]
      )
      .catch(() => {});
  }

  return {
    riskScore,
    band,
    decision,
    reasonCodes,
    triggeredRules,
    assessmentId,
    isHold: decision === 'HOLD',
    isBlock: decision === 'BLOCK',
    isFraud: decision === 'HOLD' || decision === 'BLOCK' || band === 'HIGH',
    reason: reasonCodes.join(', ') || null,
  };
}

async function persistAssessment(row) {
  try {
    const uuid = uuidv4();
    const result = await db.insert(TABLES.FRAUD_ASSESSMENTS, {
      uuid,
      user_id: row.userId || null,
      loan_application_id: row.loanApplicationId || null,
      stage: row.stage,
      risk_score: row.riskScore,
      band: row.band,
      decision: row.decision,
      reason_codes: JSON.stringify(row.reasonCodes || []),
      triggered_rules: JSON.stringify(row.triggeredRules || []),
      verification_status: row.decision === 'CONTINUE' ? 'cleared' : 'pending',
      details: JSON.stringify(row.details || {}),
    });
    return result?.insertId || null;
  } catch (err) {
    console.error('[FraudDetection] persistAssessment failed:', err.message);
    return null;
  }
}

/**
 * Open HIGH/CONFIRMED holds that block offer/disburse until cleared.
 */
async function getOpenBlockingAssessment(loanApplicationId) {
  if (!loanApplicationId) return null;
  try {
    return await db.select(
      TABLES.FRAUD_ASSESSMENTS,
      '*',
      `loan_application_id = ? AND decision IN ('HOLD','BLOCK') AND verification_status = 'pending'
       AND band IN ('HIGH','CONFIRMED') ORDER BY id DESC LIMIT 1`,
      [loanApplicationId]
    );
  } catch (err) {
    // Table may not exist yet before migration
    console.warn('[FraudDetection] getOpenBlockingAssessment:', err.message);
    return null;
  }
}

async function assertNoOpenFraudHold(loanApplicationId, { alsoCheckLegacyFlag = true } = {}) {
  if (!HOLD_ENABLED) return { ok: true };

  const open = await getOpenBlockingAssessment(loanApplicationId);
  if (open) {
    const err = new Error(
      `Fraud hold active (${open.band}/${open.decision}). Clear via fraud review before continuing.`
    );
    err.code = 'FRAUD_HOLD';
    err.statusCode = 403;
    err.assessmentId = open.id;
    throw err;
  }

  if (alsoCheckLegacyFlag) {
    const app = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, is_fraud_flag',
      'id = ?',
      [loanApplicationId]
    );
    if (app && Number(app.is_fraud_flag) === 1) {
      // Allow if a cleared assessment exists after the flag was set
      const cleared = await db
        .select(
          TABLES.FRAUD_ASSESSMENTS,
          'id',
          `loan_application_id = ? AND verification_status = 'cleared' ORDER BY id DESC LIMIT 1`,
          [loanApplicationId]
        )
        .catch(() => null);
      if (!cleared) {
        const err = new Error(
          'Application has an open fraud flag. Clear via fraud review before continuing.'
        );
        err.code = 'FRAUD_FLAG';
        err.statusCode = 403;
        throw err;
      }
    }
  }

  return { ok: true };
}

async function clearAssessment(assessmentId, adminId, remark) {
  return reviewAssessment(assessmentId, adminId, {
    action: 'clear',
    disposition: 'verified_legitimate',
    remark,
  });
}

/**
 * CM review disposition on an assessment.
 * @param {object} opts
 * @param {string} opts.action clear|confirm|suspect|false_positive|further_investigation|note
 * @param {string} [opts.disposition]
 * @param {string} [opts.remark]
 */
async function reviewAssessment(assessmentId, adminId, opts = {}) {
  const row = await db.select(TABLES.FRAUD_ASSESSMENTS, '*', 'id = ?', [assessmentId]);
  if (!row) throw new Error('Fraud assessment not found');

  const action = String(opts.action || 'note').toLowerCase();
  const disposition =
    opts.disposition ||
    ({
      clear: 'verified_legitimate',
      confirm: 'confirmed_fraud',
      suspect: 'suspected_fraud',
      false_positive: 'false_positive',
      further_investigation: 'further_investigation',
    }[action] || null);

  const clearsHold = ['clear', 'false_positive'].includes(action) || disposition === 'verified_legitimate' || disposition === 'false_positive';
  const confirms = action === 'confirm' || disposition === 'confirmed_fraud';

  const patch = {
    review_disposition: disposition,
    clear_remark: String(opts.remark || '').slice(0, 500) || row.clear_remark || null,
    updated_at: new Date(),
  };
  if (clearsHold) {
    patch.verification_status = 'cleared';
    patch.decision = 'CONTINUE';
    patch.cleared_by_admin_id = adminId || null;
    patch.cleared_at = new Date();
  } else if (confirms) {
    patch.verification_status = 'confirmed';
    patch.band = 'CONFIRMED';
    patch.decision = 'BLOCK';
  } else if (action === 'suspect' || disposition === 'suspected_fraud' || disposition === 'further_investigation') {
    patch.verification_status = 'pending';
    patch.decision = 'HOLD';
    patch.band = row.band === 'LOW' ? 'MEDIUM' : row.band;
  }

  try {
    await db.update(TABLES.FRAUD_ASSESSMENTS, patch, 'id = ?', [assessmentId]);
  } catch (err) {
    // review_disposition column may be missing before migration 181
    delete patch.review_disposition;
    await db.update(TABLES.FRAUD_ASSESSMENTS, patch, 'id = ?', [assessmentId]);
  }

  await db
    .insert(TABLES.FRAUD_REVIEW_ACTIONS, {
      assessment_id: assessmentId,
      admin_id: adminId || null,
      action: action.slice(0, 40),
      remark: String(opts.remark || '').slice(0, 1000) || null,
      previous_band: row.band,
      new_band: patch.band || row.band,
      previous_decision: row.decision,
      new_decision: patch.decision || row.decision,
    })
    .catch((e) => console.warn('[FraudDetection] review action insert:', e.message));

  if (row.loan_application_id && clearsHold) {
    await db
      .update(TABLES.LOAN_APPLICATIONS, { is_fraud_flag: 0, updated_at: new Date() }, 'id = ?', [
        row.loan_application_id,
      ])
      .catch(() => {});
  }
  if (row.loan_application_id && confirms) {
    await db
      .update(TABLES.LOAN_APPLICATIONS, { is_fraud_flag: 1, updated_at: new Date() }, 'id = ?', [
        row.loan_application_id,
      ])
      .catch(() => {});
  }

  return { success: true, assessmentId, disposition, action };
}

/**
 * Fast fraud tab payload. Avoids collectIdentityMatches (Redis + peer JOINs) on every open.
 * Linked LANs come from assessment peerIds / matchingApps. Identity peers load only when includeIdentityPeers.
 */
async function getApplicationFraudBundle(applicationId, { includeIdentityPeers = false } = {}) {
  const [assessments, app] = await Promise.all([
    db
      .queryAll(
        `SELECT * FROM ${TABLES.FRAUD_ASSESSMENTS}
         WHERE loan_application_id = ? ORDER BY id DESC LIMIT 10`,
        [applicationId]
      )
      .catch(() => []),
    db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, lead_id, application_status, is_fraud_flag',
      'id = ?',
      [applicationId]
    ),
  ]);

  const latest = (assessments || [])[0] || null;
  const details = parseJsonField(latest?.details, {});
  const rules = parseJsonField(latest?.triggered_rules, []);
  const peerIdSet = new Set();
  for (const r of Array.isArray(rules) ? rules : []) {
    for (const id of r?.peerIds || []) {
      if (id) peerIdSet.add(Number(id));
    }
  }

  const fromDetails = Array.isArray(details?.matchingLans) ? details.matchingLans : [];
  const fromRules = (Array.isArray(rules) ? rules : []).flatMap((r) =>
    Array.isArray(r?.matchingApps) ? r.matchingApps : []
  );
  const existing = [...fromDetails, ...fromRules].filter((x) => x?.lead_id || x?.loan_application_id);
  const needPeerResolve = existing.length === 0 && peerIdSet.size > 0;

  const assessmentIds = (assessments || []).map((a) => a.id).filter(Boolean);

  const [reviewHistory, linkedFromPeers, observations, identityMatches] = await Promise.all([
    assessmentIds.length
      ? db
          .queryAll(
            `SELECT * FROM ${TABLES.FRAUD_REVIEW_ACTIONS}
             WHERE assessment_id IN (${assessmentIds.map(() => '?').join(',')})
             ORDER BY id DESC LIMIT 40`,
            assessmentIds
          )
          .catch(() => [])
      : Promise.resolve([]),
    needPeerResolve
      ? resolveLinkedLoansForPeerIds([...peerIdSet], { limit: 20 })
      : Promise.resolve([]),
    app?.user_id
      ? db
          .queryAll(
            `SELECT id_type, fingerprint, raw_value_masked, source, observed_at, loan_application_id
             FROM ${TABLES.IDENTITY_OBSERVATIONS}
             WHERE user_id = ?
             ORDER BY id DESC LIMIT 20`,
            [app.user_id]
          )
          .catch(() => [])
      : Promise.resolve([]),
    includeIdentityPeers && app?.user_id
      ? require('./identityObservationService')
          .collectIdentityMatches(app.user_id, applicationId)
          .catch(() => ({}))
      : Promise.resolve({
          bank: [],
          pan: [],
          mobile: [],
          email: [],
          aadhaar: [],
          uan: [],
          reference_mobile: [],
        }),
  ]);

  let linkedLoans = [];
  if (existing.length) {
    const seen = new Set();
    linkedLoans = existing
      .filter((x) => {
        const key = String(x.lead_id || x.loan_application_id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 20);
  } else {
    linkedLoans = linkedFromPeers || [];
  }

  const linkageRule = (Array.isArray(rules) ? rules : []).find(
    (r) => String(r?.rule || '').includes('BANK') || String(r?.rule || '').includes('PAN')
  );
  if (linkedLoans.length && linkageRule?.rule) {
    linkedLoans = linkedLoans.map((l) => ({
      ...l,
      link_reason: String(linkageRule.rule).includes('BANK')
        ? 'Same bank account'
        : String(linkageRule.rule).includes('PAN')
          ? 'Same PAN'
          : 'Shared identity',
    }));
  }

  return {
    application: app,
    assessments: assessments || [],
    identityMatches: identityMatches || {},
    observations: observations || [],
    reviewHistory: reviewHistory || [],
    linkedLoans,
  };
}

async function listOpenAssessments({ limit = 50, offset = 0 } = {}) {
  const lim = Math.min(200, Math.max(1, Number(limit) || 50));
  const off = Math.max(0, Number(offset) || 0);
  try {
    const rows = await db.queryAll(
      `SELECT fa.*, la.lead_id, la.application_status, la.user_id AS app_user_id,
              la.submitted_at, la.rejection_reason,
              up.full_name AS customer_name, u.customer_code, u.mobile AS customer_mobile
       FROM ${TABLES.FRAUD_ASSESSMENTS} fa
       LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = fa.loan_application_id
       LEFT JOIN ${TABLES.USERS} u ON u.id = COALESCE(fa.user_id, la.user_id)
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
       WHERE fa.verification_status = 'pending' AND fa.decision IN ('HOLD','BLOCK','STEP_UP')
       ORDER BY fa.risk_score DESC, fa.id DESC
       LIMIT ? OFFSET ?`,
      [lim, off]
    );
    return rows || [];
  } catch (err) {
    console.warn('[FraudDetection] listOpenAssessments:', err.message);
    return [];
  }
}

module.exports = {
  evaluate,
  persistAssessment,
  getOpenBlockingAssessment,
  assertNoOpenFraudHold,
  clearAssessment,
  reviewAssessment,
  getApplicationFraudBundle,
  listOpenAssessments,
  HOLD_ENABLED,
  WEIGHTS,
  normalizePan,
  bankFingerprint,
};
