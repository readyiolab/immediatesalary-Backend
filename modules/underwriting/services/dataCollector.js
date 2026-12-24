const db = require('../../../config/database');
const { indiaCivilDate } = require('../../../utils/date/indiaCalendar');
const TABLES = require('../../../config/tables');
const crifCredgenxService = require('../../../services/credit/crifCredgenxService');
const { mapDigitapAaType1 } = require('../../credit-decision/integrations/digitapAaType1Mapper');
const snapshotRepository = require('../repositories/snapshotRepository');
const { httpError } = require('./errors');

async function guard(label, fn, fallback) {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    console.error(`[UW] ${label} skipped: ${error.message}`);
    return { ok: false, value: fallback };
  }
}

function ageYears(dob, asOf) {
  if (!dob) return null;
  const d = new Date(`${String(dob).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  let years = asOf.getUTCFullYear() - d.getUTCFullYear();
  const month = asOf.getUTCMonth() - d.getUTCMonth();
  if (month < 0 || (month === 0 && asOf.getUTCDate() < d.getUTCDate())) years -= 1;
  return years;
}

function ageDays(from, asOf) {
  if (!from) return null;
  const d = new Date(from);
  if (Number.isNaN(d.getTime())) return null;
  return Math.floor((asOf.getTime() - d.getTime()) / 86400000);
}

function parseRaw(value) {
  if (value == null) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function bureauDisplayName(mapped) {
  const names = mapped?.identity_variations?.names;
  if (!Array.isArray(names) || !names.length) return null;
  const row = names[0];
  if (typeof row === 'string') return row;
  return row?.value || row?.VALUE || row?.name || null;
}

async function loadCrif(app, asOf) {
  const result = {
    available: false,
    failed: true,
    mapped: null,
    ageDays: null,
    snapshotId: null,
  };
  try {
    const report = await crifCredgenxService.fetchAndStoreReport({
      userId: app.user_id,
      applicationId: app.id,
      force: false,
    });
    if (!report?.id) return result;
    const full = await db.select(
      TABLES.CIBIL_REPORTS,
      'id, raw_report_json, provider_result_code, created_at, cibil_score, total_accounts, active_accounts, total_overdue_amount, days_past_due, hard_inquiries_6months, tradelines_json',
      'id = ?',
      [report.id]
    );
    const raw = parseRaw(full?.raw_report_json);
    if (!raw) return result;
    const snap = await snapshotRepository.saveBureau({
      loanApplicationId: app.id,
      userId: app.user_id,
      sourceRowId: full.id,
      rawPayload: typeof full.raw_report_json === 'string' ? full.raw_report_json : JSON.stringify(raw),
      provider: 'crif_credgenx',
      resultCode: full.provider_result_code,
      fetchedAt: full.created_at || null,
    });
    const tradelines = parseRaw(full.tradelines_json) || [];
    const parsed = {
      resultCode: Number(full.provider_result_code),
      mapped: {
        ready: full.provider_result_code === 101,
        cibil_score: full.cibil_score,
        total_accounts: full.total_accounts,
        active_accounts: full.active_accounts,
        overdue_amount: full.total_overdue_amount,
        days_past_due: full.days_past_due,
        hard_inquiries_6months: full.hard_inquiries_6months,
        tradelines,
      },
    };
    const code = Number(full.provider_result_code ?? parsed.resultCode);
    const failed = code === 103;
    return {
      available: !failed,
      failed,
      mapped: parsed.mapped,
      ageDays: ageDays(full.created_at, asOf),
      snapshotId: snap.id,
    };
  } catch (error) {
    console.error(`[UW] CRIF unavailable app=${app.id}: ${error.message}`);
    return result;
  }
}

async function loadAa(app, asOf) {
  const empty = {
    available: false,
    failed: true,
    ageDays: null,
    snapshotId: null,
    salaryTransactions: [],
    transactions: [],
    monthly: [],
    holderName: null,
  };
  try {
    const session = await db.query(
      `SELECT id, raw_report_json, report_fetched_at, granted_at
       FROM ${TABLES.AA_CONSENT_SESSIONS}
       WHERE loan_application_id = ? AND raw_report_json IS NOT NULL
       ORDER BY id DESC LIMIT 1`,
      [app.id]
    );
    const raw = parseRaw(session?.raw_report_json);
    if (!raw) return empty;
    const fetchedAt = session.report_fetched_at || session.granted_at || null;
    const snap = await snapshotRepository.saveAa({
      loanApplicationId: app.id,
      userId: app.user_id,
      sourceRowId: session.id,
      rawPayload: typeof session.raw_report_json === 'string'
        ? session.raw_report_json
        : JSON.stringify(raw),
      provider: 'digitap_aa',
      fetchedAt,
    });
    const mapped = mapDigitapAaType1(raw);
    if (!mapped?.ready) return { ...empty, snapshotId: snap.id };
    return {
      available: true,
      failed: false,
      ageDays: ageDays(fetchedAt, asOf),
      snapshotId: snap.id,
      salaryTransactions: mapped.ui?.salary_transactions || [],
      transactions: mapped.ui?.recent_transactions || [],
      monthly: mapped.ui?.monthly || [],
      holderName: mapped.ui?.accounts?.[0]?.holder_name || null,
    };
  } catch (error) {
    console.error(`[UW] AA unavailable app=${app.id}: ${error.message}`);
    return empty;
  }
}

async function loadFlags(app, profile) {
  const pan = profile?.pancard ? String(profile.pancard).trim().toUpperCase() : '';
  const mobile = profile?.mobile ? String(profile.mobile).trim() : '';
  const deviceId = app.device_id ? String(app.device_id) : '';
  const ip = app.ip_address ? String(app.ip_address) : '';

  let fraudHit = 0;
  if (pan || mobile) {
    const blacklisted = await db.query(
      `SELECT id FROM ${TABLES.BLACKLISTED_CUSTOMERS}
       WHERE (pan_card = ? AND pan_card <> '') OR (mobile = ? AND mobile <> '')
       LIMIT 1`,
      [pan, mobile]
    );
    if (blacklisted) fraudHit = 1;
  }
  if (!fraudHit && (pan || mobile || deviceId || ip)) {
    const blocked = await db.query(
      `SELECT id FROM ${TABLES.BLOCKED_IDENTIFIERS}
       WHERE is_active = 1 AND (
         (identifier_type = 'pan' AND identifier_value = ?)
         OR (identifier_type = 'mobile' AND identifier_value = ?)
         OR (identifier_type = 'device_id' AND identifier_value = ?)
         OR (identifier_type = 'ip' AND identifier_value = ?)
       ) LIMIT 1`,
      [pan, mobile, deviceId, ip]
    );
    if (blocked) fraudHit = 1;
  }

  let duplicateHit = 0;
  if (pan) {
    const otherPan = await db.select(
      TABLES.USER_PROFILES,
      'user_id',
      'pancard = ? AND user_id <> ?',
      [pan, app.user_id]
    );
    if (otherPan) duplicateHit = 1;
  }
  if (!duplicateHit && mobile) {
    const otherMobile = await db.select(
      TABLES.USER_PROFILES,
      'user_id',
      'mobile = ? AND user_id <> ?',
      [mobile, app.user_id]
    );
    if (otherMobile) duplicateHit = 1;
  }
  if (!duplicateHit && deviceId) {
    const row = await db.query(
      `SELECT COUNT(DISTINCT user_id) AS total
       FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE device_id = ? AND user_id <> ?`,
      [deviceId, app.user_id]
    );
    if (Number(row?.total || 0) >= 2) duplicateHit = 1;
  }
  return { fraudHit, duplicateHit };
}

async function loadServiceable(profile) {
  const pincode = profile?.pincode ? String(profile.pincode).trim() : '';
  const state = profile?.state ? String(profile.state).trim() : '';
  const city = profile?.city ? String(profile.city).trim() : '';
  if (!pincode && !state && !city) return null;
  if (pincode) {
    const blocked = await db.select(
      TABLES.BLOCKED_LOCATIONS,
      'id',
      'block_type = ? AND value = ? AND is_active = 1',
      ['pincode', pincode]
    );
    if (blocked) return 0;
  }
  if (state) {
    const blocked = await db.select(
      TABLES.BLOCKED_LOCATIONS,
      'id',
      'block_type = ? AND value = ? AND is_active = 1',
      ['state', state]
    );
    if (blocked) return 0;
  }
  if (city) {
    const row = await db.select(
      TABLES.CITY_SOURCING_CONFIG,
      'is_serviceable',
      'city_name = ?',
      [city]
    );
    if (row && Number(row.is_serviceable) === 0) return 0;
  }
  return 1;
}

async function loadStoredScores(userId) {
  const scores = [];
  try {
    const pan = await db.query(
      `SELECT name_match FROM ${TABLES.PAN_VERIFICATIONS} WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
      [userId]
    );
    if (pan && pan.name_match != null) scores.push(Number(pan.name_match) ? 100 : 0);
  } catch (error) {
    console.error(`[UW] PAN name match unavailable user=${userId}: ${error.message}`);
  }
  try {
    const bank = await db.query(
      `SELECT fuzzy_match_score FROM ${TABLES.DISBURSAL_BANK_DETAILS} WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
      [userId]
    );
    if (bank && bank.fuzzy_match_score != null) scores.push(Number(bank.fuzzy_match_score));
  } catch (error) {
    console.error(`[UW] Bank name match unavailable user=${userId}: ${error.message}`);
  }
  return scores.filter((n) => Number.isFinite(n));
}

async function loadHistory(app) {
  const closed = await db.query(
    `SELECT COUNT(*) AS total FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE user_id = ? AND id <> ? AND application_status = 'closed'`,
    [app.user_id, app.id]
  );
  const repayments = await db.queryAll(
    `SELECT r.id, r.status, r.due_date, r.paid_at, r.payment_date
     FROM ${TABLES.REPAYMENTS} r
     INNER JOIN ${TABLES.LOAN_APPLICATIONS} a ON a.id = r.loan_application_id
     WHERE a.user_id = ? AND a.application_status IN ('disbursed','closed','defaulted','settlement_closed')`,
    [app.user_id]
  );
  return {
    completedLoans: Number(closed?.total || 0),
    repayments: repayments || [],
  };
}

async function collect(loanApplicationId) {
  const app = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, product_id, principal_amount, device_id, ip_address',
    'id = ?',
    [loanApplicationId]
  );
  if (!app) throw httpError(404, 'Application not found');

  const asOf = new Date();
  const profile = await db.select(
    TABLES.USER_PROFILES,
    'full_name, dob, employment_type, company_name, pincode, city, state, pancard, mobile',
    'user_id = ?',
    [app.user_id]
  );
  const { getLoanTerms } = require('../../../config/loanTermsDefaults');
  const product = { product_code: getLoanTerms().scheme_code };

  const flagsResult = await guard(
    'fraud checks',
    () => loadFlags(app, profile),
    { fraudHit: null, duplicateHit: null }
  );
  const serviceableResult = await guard('serviceability', () => loadServiceable(profile), null);
  const historyResult = await guard(
    'loan history',
    () => loadHistory(app),
    { completedLoans: 0, repayments: [] }
  );
  const [crif, aa, scores] = await Promise.all([
    loadCrif(app, asOf),
    loadAa(app, asOf),
    loadStoredScores(app.user_id),
  ]);
  const flags = flagsResult.value;
  const serviceable = serviceableResult.value;
  const history = historyResult.value;

  return {
    asOf,
    applicationId: app.id,
    userId: app.user_id,
    productCode: product?.product_code || 'SALARY_ADVANCE',
    requestedAmount: app.principal_amount == null ? null : Number(app.principal_amount),
    disbursalDate: indiaCivilDate(asOf),
    age: ageYears(profile?.dob, asOf),
    employmentType: profile?.employment_type ? String(profile.employment_type).toLowerCase() : null,
    companyName: profile?.company_name || null,
    profileName: profile?.full_name || null,
    bureauName: bureauDisplayName(crif.mapped),
    bankName: aa.holderName,
    crif,
    aa,
    fraudHit: flags.fraudHit,
    duplicateHit: flags.duplicateHit,
    serviceable,
    checksDegraded: !flagsResult.ok || !serviceableResult.ok || !historyResult.ok,
    storedScores: scores,
    completedLoans: history.completedLoans,
    repayments: history.repayments,
  };
}

module.exports = { collect, ageYears, ageDays };
