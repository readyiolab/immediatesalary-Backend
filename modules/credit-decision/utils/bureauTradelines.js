/**
 * Parse bureau tradelines from tbl_cibil_reports.raw_report_json
 * or credit-decision mapped accounts/tradelines.
 *
 * Accepts:
 * - Mapped: { accounts: [...] } / { tradelines: [...] }
 * - Digitap vendor: RETAIL_ACCOUNT_DETAILS / result.result_json.RETAIL_ACCOUNT_DETAILS
 */

const SECURED_TYPE_PATTERNS = [
  /home\s*loan/i,
  /housing/i,
  /mortgage/i,
  /vehicle/i,
  /auto\s*loan/i,
  /two[\s-]?wheeler/i,
  /gold\s*loan/i,
  /loan\s*against\s*property/i,
  /\blap\b/i,
  /property/i,
  /secured/i,
];

const COMPARABLE_TYPE_PATTERNS = [
  /personal\s*loan/i,
  /consumer\s*loan/i,
  /payday/i,
  /short[\s-]?term/i,
  /unsecured/i,
  /consumer\s*durable/i,
  /pl\b/i,
  /stl\b/i,
];

function money(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function parseJsonMaybe(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Unwrap Digitap / CRIF vendor envelopes to the report object that holds accounts.
 */
function unwrapReportRoot(parsed) {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const candidates = [
    parsed,
    parsed.result_json,
    parsed.RESULT_JSON,
    parsed.result?.result_json,
    parsed.result?.RESULT_JSON,
    parsed.credit_report,
    parsed.CREDIT_REPORT,
    parsed.data,
  ];
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    if (
      Array.isArray(c.accounts) ||
      Array.isArray(c.tradelines) ||
      Array.isArray(c.Accounts) ||
      Array.isArray(c.RETAIL_ACCOUNT_DETAILS) ||
      Array.isArray(c['RETAIL-ACCOUNT-DETAILS']) ||
      Array.isArray(c.ACCOUNT_DETAILS) ||
      Array.isArray(c.CIR_ACCOUNT_DETAILS)
    ) {
      return c;
    }
  }
  // Dig deeper one level into result
  if (parsed.result && typeof parsed.result === 'object') {
    const inner = unwrapReportRoot(parsed.result);
    if (inner && inner !== parsed.result) return inner;
  }
  return parsed;
}

function collectAccountList(root) {
  if (!root || typeof root !== 'object') return null;
  const bags = [
    root.accounts,
    root.tradelines,
    root.Accounts,
    root.RETAIL_ACCOUNT_DETAILS,
    root['RETAIL-ACCOUNT-DETAILS'],
    root.ACCOUNT_DETAILS,
    root.CIR_ACCOUNT_DETAILS,
    root.TRADELINES,
    root.response,
    root.RESPONSE,
  ];
  for (const bag of bags) {
    if (Array.isArray(bag) && bag.length) return bag;
    if (bag && typeof bag === 'object' && !Array.isArray(bag)) return [bag];
  }
  return null;
}

function normalizeType(account) {
  return String(
    account.account_type ||
      account.acct_type ||
      account['ACCT-TYPE'] ||
      account.ACCOUNT_TYPE ||
      account.AccountType ||
      account.portfolio_type ||
      account.type ||
      account.loan_type ||
      account.product_type ||
      ''
  ).trim();
}

function isSecured(account) {
  if (account.secured === true || account.is_secured === true) return true;
  if (account.secured === false || account.is_secured === false) return false;
  const secStatus = String(
    account.security_status || account.SECURITY_STATUS || account['SECURITY-STATUS'] || ''
  ).toLowerCase();
  if (/un[-\s]?secured/.test(secStatus)) return false;
  if (/secured/.test(secStatus) && !/un/.test(secStatus)) return true;
  const type = normalizeType(account);
  return SECURED_TYPE_PATTERNS.some((re) => re.test(type));
}

function isComparableUnsecured(account) {
  if (isSecured(account)) return false;
  const type = normalizeType(account);
  if (!type) {
    // Unknown type + not marked secured → treat as comparable unsecured personal-style
    return true;
  }
  if (COMPARABLE_TYPE_PATTERNS.some((re) => re.test(type))) return true;
  if (/unsecured/i.test(type)) return true;
  return false;
}

function isActive(account) {
  const status = String(
    account.status ||
      account.account_status ||
      account.ACCOUNT_STATUS ||
      account['ACCOUNT-STATUS'] ||
      'active'
  ).toLowerCase();
  if (['closed', 'written_off', 'settled', 'inactive'].includes(status)) return false;
  if (/close|written.?off|settled|inactive/.test(status)) return false;
  return true;
}

function accountAmount(account) {
  return money(
    account.sanctioned_amount ??
      account.disbursed_amt ??
      account['DISBURSED-AMT'] ??
      account.HIGH_CREDIT_OR_SANCTIONED_AMOUNT ??
      account.SanctionedAmount ??
      account.high_credit ??
      account.CREDIT_LIMIT ??
      account['CREDIT-LIMIT'] ??
      account.credit_limit ??
      account.amount ??
      account.loan_amount ??
      account.current_balance ??
      account.current_bal ??
      account['CURRENT-BAL'] ??
      account.CURRENT_BALANCE ??
      account.outstanding ??
      0
  );
}

/**
 * @param {object|string|null} rawReportJson
 * @returns {{
 *   available: boolean,
 *   accounts: Array<object>,
 *   comparable: Array<object>,
 *   highestComparable: number|null,
 *   activeUnsecuredCount: number
 * }}
 */
function parseBureauTradelines(rawReportJson) {
  const parsed = parseJsonMaybe(rawReportJson);
  if (!parsed) {
    return {
      available: false,
      accounts: [],
      comparable: [],
      highestComparable: null,
      activeUnsecuredCount: 0,
    };
  }

  const root = unwrapReportRoot(parsed);
  const list = collectAccountList(root);

  if (!list) {
    return {
      available: false,
      accounts: [],
      comparable: [],
      highestComparable: null,
      activeUnsecuredCount: 0,
    };
  }

  const accounts = list.map((a) => ({
    type: normalizeType(a) || 'unknown',
    amount: accountAmount(a),
    outstanding: money(
      a.current_balance ?? a.current_bal ?? a['CURRENT-BAL'] ?? a.CURRENT_BALANCE ?? a.outstanding ?? 0
    ),
    dpd: Number(a.dpd ?? a.days_past_due ?? a.DAYS_PAST_DUE ?? a.DPD ?? 0) || 0,
    active: isActive(a),
    secured: isSecured(a),
    comparable: false,
    raw: a,
  }));

  for (const a of accounts) {
    a.comparable = a.active && isComparableUnsecured(a.raw);
  }

  const comparable = accounts.filter((a) => a.comparable);
  const activeUnsecuredCount = accounts.filter((a) => a.active && !a.secured).length;
  const highestComparable =
    comparable.length > 0 ? Math.max(...comparable.map((a) => a.amount)) : null;

  return {
    available: true,
    accounts,
    comparable,
    highestComparable: highestComparable != null ? money(highestComparable) : null,
    activeUnsecuredCount,
  };
}

module.exports = {
  parseBureauTradelines,
  unwrapReportRoot,
  collectAccountList,
  SECURED_TYPE_PATTERNS,
  COMPARABLE_TYPE_PATTERNS,
  money,
};
