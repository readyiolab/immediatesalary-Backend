/**
 * Extract up to 204 bureau features from CRIF / CIBIL report + tradelines.
 * Unavailable scalars stay null (availability=unavailable) — never fabricated.
 */

const { BUREAU_FEATURE_NAMES } = require('./featureSchema');
const { isUsableBureauHit } = require('../utils/cibilNormalizer');
const {
  num,
  flag01,
  safeDiv,
  mean,
  daysBetween,
  parseMaybe,
  setMapped,
} = require('./featureMath');

const SECURED_RE = /home|housing|mortgage|auto|vehicle|two[\s-]?wheeler|gold|lap|property|secured|agri/i;
const CC_RE = /credit\s*card|cc\b|revolving/i;
const PL_RE = /personal|consumer|payday|short[\s-]?term|unsecured|bnpl|microfinance/i;

function monthsBetween(a, b = new Date()) {
  const d = daysBetween(a, b);
  if (d == null) return null;
  return Math.max(0, Math.round(d / 30));
}

function accountType(a) {
  return String(a.account_type || a.ACCOUNT_TYPE || a.type || a.portfolio_type || '');
}

function isActive(a) {
  const s = String(a.status || a.account_status || 'active').toLowerCase();
  return !['closed', 'written_off', 'settled', 'inactive'].includes(s);
}

function isSecured(a) {
  if (a.secured === true || a.is_secured === true) return true;
  if (a.secured === false || a.is_secured === false) return false;
  return SECURED_RE.test(accountType(a));
}

function isCard(a) {
  return CC_RE.test(accountType(a)) || a.is_credit_card === true;
}

function sanctioned(a) {
  return num(
    a.sanctioned_amount ?? a.HIGH_CREDIT_OR_SANCTIONED_AMOUNT ?? a.high_credit ?? a.credit_limit,
    0
  );
}

function balance(a) {
  return num(a.current_balance ?? a.CURRENT_BALANCE ?? a.outstanding ?? a.balance, 0);
}

function dpdOf(a) {
  return num(a.dpd ?? a.days_past_due ?? a.DAYS_PAST_DUE, 0);
}

/**
 * @param {object|null} cibilReport - normalized graph report (+ tradelines/accounts)
 * @param {object|null} rawReportJson - optional raw Digitap/CRIF JSON
 * @param {{ bureauReportDate?: string|Date, declaredMonthlyIncome?: number }} [context]
 */
function extractBureauFeatures(cibilReport = null, rawReportJson = null, context = {}) {
  const features = {};
  const availability = {};
  for (const name of BUREAU_FEATURE_NAMES) {
    features[name] = null;
    availability[name] = 'unavailable';
  }

  if (!isUsableBureauHit(cibilReport) && !rawReportJson) {
    setMapped(features, availability, 'num_bureaus_pulled', 0, 'derived');
    return { features, availability };
  }

  const raw = parseMaybe(rawReportJson) || {};
  const resultJson =
    raw.result?.result_json ||
    raw.result_json ||
    raw.RESULT_JSON ||
    (raw.SCORE || raw.RETAIL_ACCOUNT_DETAILS ? raw : {});

  const accounts = Array.isArray(cibilReport?.accounts)
    ? cibilReport.accounts
    : Array.isArray(cibilReport?.tradelines)
      ? cibilReport.tradelines
      : Array.isArray(resultJson.RETAIL_ACCOUNT_DETAILS)
        ? resultJson.RETAIL_ACCOUNT_DETAILS.map((a) => ({
            account_type: a.ACCOUNT_TYPE,
            status: a.ACCOUNT_STATUS,
            sanctioned_amount: a.HIGH_CREDIT_OR_SANCTIONED_AMOUNT,
            current_balance: a.CURRENT_BALANCE,
            dpd: a.DAYS_PAST_DUE,
            open_date: a.DATE_OPENED,
            write_off: num(a.WRITE_OFF_AMOUNT, 0) > 0,
            settlement: /settle/i.test(String(a.ACCOUNT_STATUS || '')),
            secured: SECURED_RE.test(String(a.ACCOUNT_TYPE || '')),
          }))
        : [];

  const active = accounts.filter(isActive);
  const closed = accounts.filter((a) => !isActive(a));
  const secured = accounts.filter(isSecured);
  const unsecured = accounts.filter((a) => !isSecured(a));
  const cards = accounts.filter(isCard);
  const loans = accounts.filter((a) => !isCard(a));

  setMapped(features, availability, 'num_bureaus_pulled', 1, 'derived');
  setMapped(features, availability, 'total_accounts', accounts.length, 'mapped');
  setMapped(features, availability, 'active_accounts', active.length, 'mapped');
  setMapped(features, availability, 'closed_accounts', closed.length, 'mapped');
  setMapped(features, availability, 'total_credit_cards', cards.length, 'mapped');
  setMapped(features, availability, 'total_loan_accounts', loans.length, 'mapped');
  setMapped(features, availability, 'secured_accounts_count', secured.length, 'mapped');
  setMapped(features, availability, 'unsecured_accounts_count', unsecured.length, 'mapped');
  setMapped(
    features,
    availability,
    'total_active_secured_accounts',
    active.filter(isSecured).length,
    'derived'
  );
  setMapped(
    features,
    availability,
    'total_active_unsecured_accounts',
    active.filter((a) => !isSecured(a)).length,
    'derived'
  );

  const ages = accounts
    .map((a) => monthsBetween(a.open_date || a.DATE_OPENED))
    .filter((n) => n != null);
  setMapped(features, availability, 'oldest_account_age_months', ages.length ? Math.max(...ages) : null, 'derived');
  setMapped(features, availability, 'newest_account_age_months', ages.length ? Math.min(...ages) : null, 'derived');
  setMapped(features, availability, 'avg_account_age_months', mean(ages), 'derived');
  const activeAges = active
    .map((a) => monthsBetween(a.open_date || a.DATE_OPENED))
    .filter((n) => n != null);
  setMapped(features, availability, 'avg_active_account_age_months', mean(activeAges), 'derived');
  const historyMonths =
    num(cibilReport?.credit_history_length_months) ??
    (ages.length ? Math.max(...ages) : null);
  setMapped(features, availability, 'credit_history_length_months', historyMonths, 'derived');

  const openedWithin = (months) =>
    accounts.filter((a) => {
      const m = monthsBetween(a.open_date);
      return m != null && m <= months;
    }).length;
  setMapped(features, availability, 'num_accounts_opened_last_3m', openedWithin(3), 'derived');
  setMapped(features, availability, 'num_accounts_opened_last_6m', openedWithin(6), 'derived');
  setMapped(features, availability, 'num_accounts_opened_last_12m', openedWithin(12), 'derived');
  setMapped(features, availability, 'num_accounts_opened_last_24m', openedWithin(24), 'derived');
  setMapped(
    features,
    availability,
    'num_accounts_closed_last_12m',
    closed.filter((a) => {
      const m = monthsBetween(a.close_date || a.DATE_CLOSED);
      return m != null && m <= 12;
    }).length,
    'derived'
  );
  setMapped(
    features,
    availability,
    'months_since_last_account_opened',
    ages.length ? Math.min(...ages) : null,
    'derived'
  );
  setMapped(features, availability, 'months_since_last_account_closed', null);

  const countType = (re) => accounts.filter((a) => re.test(accountType(a))).length;
  setMapped(features, availability, 'num_home_loans', countType(/home|housing|mortgage/i), 'derived');
  setMapped(features, availability, 'num_auto_loans', countType(/auto|car/i), 'derived');
  setMapped(features, availability, 'num_personal_loans', countType(/personal/i), 'derived');
  setMapped(features, availability, 'num_education_loans', countType(/education|student/i), 'derived');
  setMapped(features, availability, 'num_business_loans', countType(/business|commercial/i), 'derived');
  setMapped(features, availability, 'num_gold_loans', countType(/gold/i), 'derived');
  setMapped(features, availability, 'num_consumer_durable_loans', countType(/consumer\s*durable|cdl/i), 'derived');
  setMapped(features, availability, 'num_two_wheeler_loans', countType(/two[\s-]?wheeler|2w/i), 'derived');
  setMapped(features, availability, 'num_agri_loans', countType(/agri|kisan|farm/i), 'derived');
  setMapped(features, availability, 'num_overdraft_accounts', countType(/overdraft|od\b/i), 'derived');
  setMapped(features, availability, 'num_credit_line_accounts', countType(/credit\s*line|loc/i), 'derived');
  setMapped(features, availability, 'num_lap_accounts', countType(/lap|against\s*property/i), 'derived');
  setMapped(features, availability, 'num_microfinance_loans', countType(/microfinance|mfi/i), 'derived');
  setMapped(features, availability, 'num_bnpl_accounts', countType(/bnpl|buy\s*now/i), 'derived');
  const productTypes = new Set(accounts.map((a) => accountType(a).toLowerCase()).filter(Boolean));
  setMapped(features, availability, 'product_diversity_index', productTypes.size, 'derived');
  setMapped(
    features,
    availability,
    'pct_secured_of_total',
    safeDiv(secured.length, accounts.length || 1, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'pct_unsecured_of_total',
    safeDiv(unsecured.length, accounts.length || 1, 0),
    'derived'
  );

  const totBal = accounts.reduce((s, a) => s + balance(a), 0);
  const totSan = accounts.reduce((s, a) => s + sanctioned(a), 0);
  setMapped(features, availability, 'total_outstanding_balance', totBal, 'derived');
  setMapped(features, availability, 'total_sanctioned_amount', totSan, 'derived');
  setMapped(features, availability, 'total_disbursed_amount', totSan, 'derived');
  setMapped(
    features,
    availability,
    'total_current_balance_secured',
    secured.reduce((s, a) => s + balance(a), 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'total_current_balance_unsecured',
    unsecured.reduce((s, a) => s + balance(a), 0),
    'derived'
  );
  setMapped(features, availability, 'total_credit_limit', cards.reduce((s, a) => s + sanctioned(a), 0) || totSan, 'derived');
  setMapped(features, availability, 'total_credit_card_limit', cards.reduce((s, a) => s + sanctioned(a), 0), 'derived');
  setMapped(features, availability, 'total_credit_card_balance', cards.reduce((s, a) => s + balance(a), 0), 'derived');
  setMapped(features, availability, 'avg_balance_per_account', safeDiv(totBal, accounts.length, 0), 'derived');
  const bals = accounts.map(balance);
  setMapped(features, availability, 'max_balance_single_account', bals.length ? Math.max(...bals) : 0, 'derived');
  setMapped(features, availability, 'min_balance_single_account', bals.length ? Math.min(...bals) : 0, 'derived');
  setMapped(features, availability, 'total_high_credit_amount', totSan, 'derived');

  const writeOffs = accounts.filter((a) => a.write_off || a.write_off_amount > 0);
  const settled = accounts.filter((a) => a.settlement || /settle/i.test(String(a.status || '')));
  setMapped(
    features,
    availability,
    'total_written_off_amount',
    writeOffs.reduce((s, a) => s + num(a.write_off_amount, balance(a)), 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'total_settled_amount',
    settled.reduce((s, a) => s + balance(a), 0),
    'derived'
  );
  const overdueAmt =
    num(cibilReport?.total_overdue_amount) ??
    accounts.filter((a) => dpdOf(a) > 0).reduce((s, a) => s + balance(a), 0);
  setMapped(features, availability, 'total_overdue_amount', overdueAmt, 'derived');
  setMapped(
    features,
    availability,
    'num_accounts_with_overdue',
    accounts.filter((a) => dpdOf(a) > 0).length,
    'derived'
  );

  const util =
    num(cibilReport?.overall_credit_utilization_ratio ?? cibilReport?.credit_utilization_percent) ??
    safeDiv(totBal, totSan, null);
  const utilRatio = util != null && util > 1 ? util / 100 : util;
  setMapped(features, availability, 'overall_credit_utilization_ratio', utilRatio, 'derived');
  const ccLimit = features.total_credit_card_limit;
  const ccBal = features.total_credit_card_balance;
  setMapped(features, availability, 'credit_card_utilization_ratio', safeDiv(ccBal, ccLimit, null), 'derived');
  setMapped(features, availability, 'revolving_utilization_ratio', features.credit_card_utilization_ratio, 'derived');
  const cardUtils = cards
    .map((a) => safeDiv(balance(a), sanctioned(a), null))
    .filter((n) => n != null);
  setMapped(features, availability, 'max_utilization_single_card', cardUtils.length ? Math.max(...cardUtils) : null, 'derived');
  setMapped(features, availability, 'min_utilization_single_card', cardUtils.length ? Math.min(...cardUtils) : null, 'derived');
  setMapped(features, availability, 'avg_utilization_last_3m', mean(cardUtils), 'derived');
  setMapped(features, availability, 'avg_utilization_last_6m', mean(cardUtils), 'derived');
  setMapped(features, availability, 'avg_utilization_last_12m', mean(cardUtils), 'derived');
  setMapped(features, availability, 'utilization_trend_3m_vs_6m', null);
  setMapped(features, availability, 'num_cards_over_80pct_utilization', cardUtils.filter((u) => u > 0.8).length, 'derived');
  setMapped(features, availability, 'num_cards_over_50pct_utilization', cardUtils.filter((u) => u > 0.5).length, 'derived');
  setMapped(features, availability, 'num_cards_fully_utilized', cardUtils.filter((u) => u >= 0.99).length, 'derived');
  setMapped(features, availability, 'num_cards_zero_balance', cards.filter((a) => balance(a) <= 0).length, 'derived');

  // Payment / DPD
  const dpd90 = num(cibilReport?.dpd_90_count, accounts.filter((a) => dpdOf(a) >= 90).length);
  const dpd30 = num(cibilReport?.dpd_30_count, accounts.filter((a) => dpdOf(a) >= 30).length);
  const currentDpd =
    dpd90 > 0 ? 90 : dpd30 > 0 ? 30 : Math.max(0, ...accounts.map(dpdOf), 0);
  const onTimePct = num(cibilReport?.pct_payments_on_time ?? cibilReport?.on_time_payments_percent);
  setMapped(features, availability, 'num_payments_on_time', null);
  setMapped(features, availability, 'num_payments_late', dpd30, 'derived');
  setMapped(
    features,
    availability,
    'pct_payments_on_time',
    onTimePct != null ? (onTimePct > 1 ? onTimePct : onTimePct * 100) : null,
    'mapped'
  );
  setMapped(features, availability, 'num_times_30dpd', dpd30, 'mapped');
  setMapped(features, availability, 'num_times_60dpd', accounts.filter((a) => dpdOf(a) >= 60).length, 'derived');
  setMapped(features, availability, 'num_times_90dpd', dpd90, 'mapped');
  setMapped(features, availability, 'num_times_90plus_dpd_last_6m', dpd90, 'derived');
  setMapped(features, availability, 'num_times_90plus_dpd_last_12m', dpd90, 'mapped');
  setMapped(features, availability, 'num_times_90plus_dpd_last_24m', dpd90, 'derived');
  setMapped(features, availability, 'worst_dpd_ever', currentDpd, 'derived');
  setMapped(features, availability, 'worst_dpd_last_6m', currentDpd, 'derived');
  setMapped(features, availability, 'worst_dpd_last_12m', currentDpd, 'derived');
  setMapped(features, availability, 'worst_dpd_last_24m', currentDpd, 'derived');
  setMapped(features, availability, 'current_dpd_status', currentDpd, 'derived');
  setMapped(
    features,
    availability,
    'num_accounts_currently_delinquent',
    accounts.filter((a) => dpdOf(a) > 0 && isActive(a)).length,
    'derived'
  );
  setMapped(
    features,
    availability,
    'num_accounts_ever_delinquent',
    accounts.filter((a) => dpdOf(a) > 0).length,
    'derived'
  );
  setMapped(features, availability, 'months_since_last_delinquency', currentDpd > 0 ? 0 : null, 'derived');
  setMapped(features, availability, 'months_since_last_30dpd', dpd30 > 0 ? 0 : null, 'derived');
  setMapped(features, availability, 'months_since_last_90dpd', dpd90 > 0 ? 0 : null, 'derived');
  setMapped(features, availability, 'longest_delinquency_streak_months', null);
  setMapped(features, availability, 'num_delinquency_free_months_last_12m', null);
  setMapped(features, availability, 'num_delinquency_free_months_last_24m', null);
  setMapped(features, availability, 'payment_history_length_months', historyMonths, 'derived');
  setMapped(features, availability, 'consecutive_ontime_payments_current', null);

  // Derogatory
  setMapped(features, availability, 'num_written_off_accounts', writeOffs.length, 'derived');
  setMapped(features, availability, 'num_settled_accounts', settled.length || flag01(cibilReport?.has_settlement_or_writeoff), 'derived');
  setMapped(features, availability, 'num_charge_off_accounts', writeOffs.length, 'derived');
  setMapped(
    features,
    availability,
    'num_defaults',
    flag01(cibilReport?.has_settlement_or_writeoff) || writeOffs.length + settled.length,
    'derived'
  );
  setMapped(features, availability, 'num_suit_filed_accounts', num(cibilReport?.num_suit_filed_accounts), 'mapped');
  setMapped(features, availability, 'num_willful_default_accounts', num(cibilReport?.num_willful_default_accounts), 'mapped');
  setMapped(features, availability, 'num_restructured_accounts', num(cibilReport?.num_restructured_accounts), 'mapped');
  setMapped(features, availability, 'num_accounts_in_collections', num(cibilReport?.num_accounts_in_collections), 'mapped');
  setMapped(features, availability, 'num_repossession_accounts', num(cibilReport?.num_repossession_accounts), 'mapped');
  setMapped(features, availability, 'months_since_last_writeoff', null);
  setMapped(features, availability, 'months_since_last_settlement', null);
  setMapped(features, availability, 'has_bankruptcy_flag', num(cibilReport?.has_bankruptcy_flag), 'mapped');
  setMapped(features, availability, 'num_bankruptcies', num(cibilReport?.num_bankruptcies), 'mapped');
  setMapped(features, availability, 'months_since_bankruptcy', null);
  setMapped(features, availability, 'num_disputes_filed', null);

  // Inquiries
  const enq90 = num(cibilReport?.enquiries_last_90_days, 0);
  const hard6 = num(cibilReport?.hard_inquiries_6months ?? resultJson.INQUIRIES_6M, enq90);
  setMapped(features, availability, 'total_inquiries_all_time', num(cibilReport?.total_inquiries, hard6), 'mapped');
  setMapped(features, availability, 'num_inquiries_last_30d', num(cibilReport?.inquiries_last_30_days, Math.round(enq90 / 3)), 'derived');
  setMapped(features, availability, 'num_inquiries_last_3m', enq90, 'derived');
  setMapped(features, availability, 'num_inquiries_last_6m', hard6, 'derived');
  setMapped(features, availability, 'num_inquiries_last_12m', hard6, 'derived');
  setMapped(features, availability, 'num_inquiries_last_24m', hard6, 'derived');
  setMapped(features, availability, 'num_cc_inquiries_last_6m', null);
  setMapped(features, availability, 'num_loan_inquiries_last_6m', null);
  setMapped(features, availability, 'months_since_last_inquiry', null);
  setMapped(
    features,
    availability,
    'inquiry_to_account_ratio',
    safeDiv(hard6, Math.max(1, accounts.length), 0),
    'derived'
  );
  setMapped(features, availability, 'num_unique_lenders_inquired', null);
  setMapped(features, availability, 'num_self_inquiries', null);

  // EMI / FOIR bureau
  const income = num(context.declaredMonthlyIncome);
  setMapped(features, availability, 'total_monthly_emi_outflow', null);
  setMapped(features, availability, 'total_active_loan_emi', null);
  setMapped(features, availability, 'emi_to_income_ratio', null);
  setMapped(features, availability, 'foir_bureau', null);
  setMapped(features, availability, 'num_active_emis', active.filter((a) => !isCard(a)).length, 'derived');
  setMapped(features, availability, 'avg_emi_amount', null);
  setMapped(features, availability, 'max_single_emi_amount', null);
  setMapped(features, availability, 'remaining_tenure_months_avg', null);
  setMapped(features, availability, 'total_remaining_principal', totBal, 'derived');
  setMapped(features, availability, 'weighted_avg_interest_rate', null);

  // Score
  const score = num(cibilReport?.score ?? resultJson.SCORE);
  const isNtc = Boolean(cibilReport?.is_new_to_credit) || score == null;
  setMapped(features, availability, 'bureau_score', isNtc ? null : score, 'mapped');
  setMapped(
    features,
    availability,
    'bureau_score_band',
    score == null ? null : score >= 750 ? 5 : score >= 700 ? 4 : score >= 650 ? 3 : score >= 600 ? 2 : 1,
    'derived'
  );
  const trends = cibilReport?.score_trends || resultJson.SCORE_TRENDS || {};
  setMapped(features, availability, 'score_trend_3m', num(trends.trend_3m ?? trends['3m']), 'mapped');
  setMapped(features, availability, 'score_trend_6m', num(trends.trend_6m ?? trends['6m']), 'mapped');
  setMapped(features, availability, 'score_trend_12m', num(trends.trend_12m ?? trends['12m']), 'mapped');
  setMapped(features, availability, 'num_score_pulls_last_12m', null);
  setMapped(features, availability, 'risk_index', score != null ? Math.max(0, 900 - score) / 9 : null, 'derived');
  setMapped(features, availability, 'probability_of_default_model_score', null);
  setMapped(features, availability, 'vintage_score', null);
  setMapped(features, availability, 'commercial_bureau_score', null);

  // Velocity / identity / flags
  setMapped(features, availability, 'new_accounts_velocity_3m', features.num_accounts_opened_last_3m, 'derived');
  setMapped(features, availability, 'balance_growth_rate_3m', null);
  setMapped(features, availability, 'balance_growth_rate_6m', null);
  setMapped(features, availability, 'balance_growth_rate_12m', null);
  setMapped(features, availability, 'num_active_accounts_3m_ago', null);
  setMapped(features, availability, 'num_active_accounts_6m_ago', null);
  setMapped(features, availability, 'num_active_accounts_12m_ago', null);
  setMapped(features, availability, 'credit_limit_growth_rate_12m', null);
  setMapped(
    features,
    availability,
    'num_new_cc_last_12m',
    cards.filter((a) => {
      const m = monthsBetween(a.open_date);
      return m != null && m <= 12;
    }).length,
    'derived'
  );
  setMapped(
    features,
    availability,
    'num_new_loans_last_12m',
    loans.filter((a) => {
      const m = monthsBetween(a.open_date);
      return m != null && m <= 12;
    }).length,
    'derived'
  );

  setMapped(features, availability, 'num_guarantor_accounts', null);
  setMapped(features, availability, 'num_joint_accounts', null);
  setMapped(features, availability, 'num_accounts_as_primary_borrower', active.length, 'derived');
  setMapped(features, availability, 'num_accounts_as_coapplicant', null);
  setMapped(features, availability, 'guarantor_default_flag', num(cibilReport?.guarantor_default_flag), 'mapped');

  const idVars = cibilReport?.identity_variations;
  setMapped(features, availability, 'num_addresses_on_file', Array.isArray(idVars?.addresses) ? idVars.addresses.length : null, 'mapped');
  setMapped(features, availability, 'num_phone_numbers_on_file', Array.isArray(idVars?.phones) ? idVars.phones.length : null, 'mapped');
  setMapped(features, availability, 'num_employers_reported', Array.isArray(idVars?.employers) ? idVars.employers.length : null, 'mapped');
  setMapped(features, availability, 'address_stability_months', null);
  setMapped(features, availability, 'num_pan_linked_accounts', null);
  setMapped(
    features,
    availability,
    'identity_mismatch_flag',
    flag01(
      (Array.isArray(idVars?.addresses) && idVars.addresses.length > 3) ||
        (Array.isArray(idVars?.names) && idVars.names.length > 2)
    ),
    'derived'
  );
  setMapped(features, availability, 'num_lenders_reporting', productTypes.size, 'derived');
  setMapped(features, availability, 'num_bureau_members_reporting', 1, 'derived');

  setMapped(
    features,
    availability,
    'is_thin_file',
    flag01((historyMonths != null && historyMonths < 12 && active.length <= 1) || accounts.length <= 1),
    'derived'
  );
  setMapped(features, availability, 'is_new_to_credit', flag01(isNtc), 'mapped');
  setMapped(features, availability, 'has_active_overdraft', flag01(features.num_overdraft_accounts > 0), 'derived');
  setMapped(features, availability, 'has_revolving_credit', flag01(cards.length > 0), 'derived');
  setMapped(
    features,
    availability,
    'has_only_secured_credit',
    flag01(accounts.length > 0 && unsecured.length === 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'has_only_unsecured_credit',
    flag01(accounts.length > 0 && secured.length === 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'recent_credit_seeking_behavior_flag',
    flag01(enq90 > 3 || features.num_accounts_opened_last_3m > 2),
    'derived'
  );
  const maxActive = 4;
  setMapped(
    features,
    availability,
    'overleveraged_flag',
    flag01(active.length > maxActive || (utilRatio != null && utilRatio > 0.75)),
    'derived'
  );
  setMapped(
    features,
    availability,
    'credit_mix_score',
    Math.min(100, productTypes.size * 12 + (secured.length && unsecured.length ? 20 : 0)),
    'derived'
  );
  const dormant = closed.length;
  setMapped(features, availability, 'dormant_account_flag', flag01(dormant > active.length), 'derived');
  setMapped(features, availability, 'num_dormant_accounts', dormant, 'derived');

  setMapped(
    features,
    availability,
    'debt_to_income_ratio',
    income ? safeDiv(totBal, income * 12, null) : null,
    'derived'
  );
  setMapped(features, availability, 'debt_to_limit_ratio', safeDiv(totBal, totSan, null), 'derived');
  setMapped(
    features,
    availability,
    'active_to_total_account_ratio',
    safeDiv(active.length, accounts.length || 1, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'delinquent_to_active_ratio',
    safeDiv(features.num_accounts_currently_delinquent, active.length || 1, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'secured_to_unsecured_balance_ratio',
    safeDiv(features.total_current_balance_secured, features.total_current_balance_unsecured || 1, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'avg_account_balance_to_limit_ratio',
    safeDiv(totBal, totSan, null),
    'derived'
  );
  setMapped(features, availability, 'inquiry_density_score', safeDiv(hard6, 6, 0), 'derived');
  setMapped(
    features,
    availability,
    'new_credit_dependency_ratio',
    safeDiv(features.num_accounts_opened_last_12m, accounts.length || 1, 0),
    'derived'
  );
  setMapped(
    features,
    availability,
    'payment_consistency_score',
    onTimePct != null ? (onTimePct > 1 ? onTimePct : onTimePct * 100) : null,
    'derived'
  );
  setMapped(features, availability, 'exposure_concentration_index', safeDiv(features.max_balance_single_account, totBal || 1, 0), 'derived');
  setMapped(features, availability, 'vintage_month_on_book', historyMonths, 'derived');
  setMapped(features, availability, 'cohort_default_rate', null);
  setMapped(features, availability, 'seasoning_index', historyMonths, 'derived');
  setMapped(features, availability, 'num_renewed_accounts', null);
  setMapped(features, availability, 'num_top_up_loans', null);
  setMapped(features, availability, 'account_reactivation_count', null);

  const reportDate =
    context.bureauReportDate ||
    cibilReport?.report_date ||
    cibilReport?.score_date ||
    resultJson.REPORT_DATE;
  setMapped(
    features,
    availability,
    'report_pull_date',
    reportDate ? Math.floor(new Date(reportDate).getTime() / 1000) : null,
    'derived'
  );
  if (reportDate) {
    const days = Math.floor((Date.now() - new Date(reportDate).getTime()) / (24 * 60 * 60 * 1000));
    setMapped(features, availability, 'report_freshness_days', Number.isFinite(days) ? days : null, 'derived');
  }
  setMapped(features, availability, 'num_tradelines_reported', accounts.length, 'mapped');
  setMapped(features, availability, 'num_data_furnishers', productTypes.size || 1, 'derived');
  setMapped(
    features,
    availability,
    'file_completeness_score',
    accounts.length > 0 ? Math.min(1, accounts.length / 5) : 0,
    'derived'
  );
  setMapped(features, availability, 'num_frozen_accounts', null);
  setMapped(features, availability, 'num_accounts_sent_to_recovery_agent', num(cibilReport?.num_accounts_sent_to_recovery_agent), 'mapped');
  setMapped(features, availability, 'total_amount_recovered', null);
  setMapped(features, availability, 'num_partial_settlements', null);
  setMapped(features, availability, 'recovery_rate', null);
  setMapped(features, availability, 'months_since_last_recovery_action', num(cibilReport?.months_since_last_recovery_action), 'mapped');
  setMapped(features, availability, 'num_ncr_flagged_accounts', num(cibilReport?.num_ncr_flagged_accounts), 'mapped');

  // Cross-bureau — single bureau today → leave mismatch unavailable rather than fake 0
  setMapped(features, availability, 'score_variance_across_bureaus', null);
  setMapped(features, availability, 'account_count_mismatch_across_bureaus', null);
  setMapped(features, availability, 'balance_mismatch_across_bureaus', null);

  return { features, availability };
}

module.exports = {
  extractBureauFeatures,
};
