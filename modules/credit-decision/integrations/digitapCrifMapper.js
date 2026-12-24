/**
 * Map Digitap Credit Analytics (CRIF) vendor JSON into tbl_cibil_reports scalars
 * and graph-friendly tradelines.
 *
 * Primary shape (API Doc v1.1):
 *   result.result_json.parsed_data["B2C-REPORT"].REPORT-DATA.STANDARD-DATA
 *     .{ SCORE[], TRADELINES[], INQUIRY-HISTORY[], ACCOUNTS-SUMMARY, TRENDS, DEMOGS }
 *
 * Legacy (v1.0 / DEMO):
 *   result.result_json.credit_report.{ scores, response[], account_summary, … }
 */

function asNumber(v, fallback = 0) {
  if (v == null || v === '') return fallback;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : fallback;
}

function asDateOnly(v) {
  if (!v) return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return null;
}

function parseDdMmYyyy(v) {
  const s = String(v || '').trim();
  const m = s.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
  if (!m) return null;
  const d = new Date(`${m[3]}-${m[2]}-${m[1]}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function unwrapResultJson(vendorResponse) {
  const result = vendorResponse?.result || vendorResponse || {};
  let json =
    result.result_json ??
    result.RESULT_JSON ??
    result.report_json ??
    (result.data?.credit_report ? result.data : result.credit_report ? result : null);
  if (typeof json === 'string' && json.trim()) {
    try {
      json = JSON.parse(json);
    } catch {
      json = { _unparsed: true };
    }
  }
  if (!json || typeof json !== 'object') json = {};
  const resultPdf = result.result_pdf || result.RESULT_PDF || null;
  return { result, resultJson: json, resultPdf };
}

/** Digitap nests bureau payload under credit_report (v1.0) or parsed_data B2C-REPORT (v1.1). */
function getCreditReport(resultJson) {
  if (!resultJson || typeof resultJson !== 'object') return {};
  if (resultJson.data?.credit_report && typeof resultJson.data.credit_report === 'object') {
    return resultJson.data.credit_report;
  }
  if (resultJson.credit_report && typeof resultJson.credit_report === 'object') {
    return resultJson.credit_report;
  }
  if (resultJson.CREDIT_REPORT && typeof resultJson.CREDIT_REPORT === 'object') {
    return resultJson.CREDIT_REPORT;
  }
  // API Doc v1.1
  const parsed = resultJson.parsed_data || resultJson.PARSED_DATA;
  if (parsed && typeof parsed === 'object') {
    const b2c = parsed['B2C-REPORT'] || parsed.B2C_REPORT || parsed['b2c-report'];
    if (b2c && typeof b2c === 'object') {
      const standard =
        b2c?.['REPORT-DATA']?.['STANDARD-DATA'] ||
        b2c?.REPORT_DATA?.STANDARD_DATA ||
        null;
      // Flatten STANDARD-DATA onto a report-like object, keep B2C root for demogs
      if (standard && typeof standard === 'object') {
        return {
          ...standard,
          _b2c: b2c,
          DEMOGS: standard.DEMOGS || b2c.DEMOGS,
        };
      }
      return b2c;
    }
  }
  return resultJson;
}

function pickScore(report) {
  // v1.1: SCORE: [{ NAME, VALUE: "510", ... }]
  const scoreArr = report?.SCORE || report?.scores;
  if (Array.isArray(scoreArr) && scoreArr.length) {
    for (const row of scoreArr) {
      const n = asNumber(row?.VALUE ?? row?.value ?? row?.score_value, null);
      if (n != null && n > 0) return Math.round(n);
    }
  }
  const candidates = [
    report?.SCORES?.SCORE?.['SCORE-VALUE'],
    report?.SCORES?.SCORE?.VALUE,
    report?.SCORES?.SCORE?.value,
    report?.scores?.score_value,
    report?.scores?.SCORE_VALUE,
    report?.SCORE,
    report?.score,
    report?.CreditScore,
    report?.credit_score,
    report?.SCORE_DETAILS?.SCORE,
    report?.ScoreDetails?.Score,
    report?.CIR_PRIMARY_SUMMARY_SEGMENT?.SCORE,
    report?.HEADER?.SCORE,
  ];
  for (const c of candidates) {
    if (Array.isArray(c)) continue;
    const n = Number(String(c || '').replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) return Math.round(n);
  }
  return null;
}

/**
 * Parse payment history strings:
 * - Legacy: "Apr:2026,000/XXX|Mar:2026,030/XXX|..."
 * - v1.1 VALUES: "000/STD|900/XXX|030/DBT|..."
 */
function parseWorstDpdFromHistory(history) {
  if (!history || typeof history !== 'string') return 0;
  let worst = 0;
  const parts = history.split('|');
  for (const part of parts) {
    const m =
      part.match(/,(\d{3})\//) ||
      part.match(/(?:^|[^\d])(\d{3})\//) ||
      part.match(/^(\d{3})\//);
    if (!m) continue;
    const dpd = Number(m[1]);
    if (Number.isFinite(dpd) && dpd > worst) worst = dpd;
  }
  return worst;
}

function extractCombinedPaymentHistory(acc) {
  if (acc.combined_payment_history || acc.COMBINED_PAYMENT_HISTORY) {
    return acc.combined_payment_history || acc.COMBINED_PAYMENT_HISTORY;
  }
  const history = acc.HISTORY || acc.history;
  if (!Array.isArray(history)) return null;
  const combined = history.find(
    (h) => String(h.NAME || h.name || '').toUpperCase() === 'COMBINED-PAYMENT-HISTORY'
  );
  return combined?.VALUES || combined?.values || null;
}

function collectAccounts(report) {
  const crifResponse = report?.RESPONSES?.RESPONSE || report?.RESPONSES?.response;
  if (Array.isArray(crifResponse)) return crifResponse.map((row) => row?.['LOAN-DETAILS'] || row?.LOAN_DETAILS || row);
  if (crifResponse && typeof crifResponse === 'object') {
    return [crifResponse?.['LOAN-DETAILS'] || crifResponse?.LOAN_DETAILS || crifResponse];
  }
  const bags = [
    report.response,
    report.RESPONSE,
    report.RETAIL_ACCOUNT_DETAILS,
    report.Accounts,
    report.accounts,
    report.ACCOUNT_DETAILS,
    report?.CIR_ACCOUNT_DETAILS,
    report?.TRADELINES,
    report?.tradelines,
  ];
  for (const bag of bags) {
    if (Array.isArray(bag) && bag.length) return bag;
    if (bag && typeof bag === 'object' && !Array.isArray(bag)) return [bag];
  }
  return [];
}

function isSecuredAccount(acc) {
  const secStatus = String(
    acc.security_status || acc.SECURITY_STATUS || acc['SECURITY-STATUS'] || ''
  ).toLowerCase();
  if (/un[-\s]?secured/.test(secStatus)) return false;
  if (/^secured$|secured/.test(secStatus) && !/un/.test(secStatus)) return true;
  if (acc.secured === true || acc.is_secured === true) return true;
  if (acc.secured === false || acc.is_secured === false) return false;
  return /home|housing|mortgage|auto|vehicle|two[\s-]?wheeler|gold|lap|property|secured/i.test(
    String(
      acc.acct_type ||
        acc['ACCT-TYPE'] ||
        acc.ACCOUNT_TYPE ||
        acc.account_type ||
        acc.AccountType ||
        ''
    )
  );
}

function mapTradeline(acc) {
  const statusRaw = String(
    acc.account_status ||
      acc.ACCOUNT_STATUS ||
      acc['ACCOUNT-STATUS'] ||
      acc.status ||
      acc.Status ||
      ''
  ).toLowerCase();
  const closed = /close|closed|inactive|written.?off|settled/.test(statusRaw);
  const paymentHistory = extractCombinedPaymentHistory(acc);
  const historyDpd = parseWorstDpdFromHistory(paymentHistory);
  const dpd = Math.max(
    historyDpd,
    asNumber(
      acc.DAYS_PAST_DUE ?? acc.dpd ?? acc.DPD ?? acc.DELAY_DAYS ?? acc.Current_Balance_Amount_Days_Past_Due,
      0
    )
  );
  const sanctioned = asNumber(
    acc.disbursed_amt ??
      acc['DISBURSED-AMT'] ??
      acc.HIGH_CREDIT_OR_SANCTIONED_AMOUNT ??
      acc.sanctioned_amount ??
      acc.SanctionedAmount ??
      acc.CREDIT_LIMIT ??
      acc['CREDIT-LIMIT'] ??
      acc.credit_limit,
    0
  );
  const outstanding = asNumber(
    acc.current_bal ??
      acc['CURRENT-BAL'] ??
      acc.CURRENT_BALANCE ??
      acc.current_balance ??
      acc.CurrentBalance ??
      acc.OUTSTANDING_BALANCE,
    0
  );
  const overdueAmt = asNumber(
    acc.overdue_amt ?? acc['OVERDUE-AMT'] ?? acc.OVERDUE_AMOUNT ?? acc.overdue_amount,
    0
  );
  const writeOffAmt = asNumber(
    acc.write_off_amt ?? acc['WRITE-OFF-AMT'] ?? acc.WRITE_OFF_AMOUNT ?? acc.write_off_amount,
    0
  );
  const settlementAmt = String(
    acc.settlement_amt ?? acc['SETTLEMENT-AMT'] ?? acc.SETTLEMENT_AMT ?? ''
  ).trim();
  const writtenOffSettled = String(
    acc.written_off_settled_status || acc['WRITTEN-OFF-SETTLED-STATUS'] || ''
  ).toLowerCase();

  return {
    account_type:
      acc.acct_type ||
      acc['ACCT-TYPE'] ||
      acc.ACCOUNT_TYPE ||
      acc.account_type ||
      acc.AccountType ||
      'Unknown',
    account_number: acc.acct_number || acc['ACCT-NUMBER'] || acc.ACCOUNT_NUMBER || null,
    credit_guarantor:
      acc.credit_guarantor || acc['CREDIT-GRANTOR'] || acc.CREDIT_GUARANTOR || null,
    sanctioned_amount: sanctioned,
    current_balance: outstanding,
    overdue_amount: overdueAmt,
    status: closed ? 'closed' : 'active',
    dpd: overdueAmt > 0 && dpd === 0 ? 30 : dpd,
    secured: isSecuredAccount(acc),
    write_off: writeOffAmt > 0 || /write.?off/i.test(writtenOffSettled),
    settlement:
      Boolean(settlementAmt) ||
      /settle/i.test(writtenOffSettled) ||
      /settle/i.test(statusRaw),
    open_date: asDateOnly(
      acc.disbursed_dt ?? acc['DISBURSED-DT'] ?? acc.DATE_OPENED ?? acc.open_date ?? acc.DateOpened
    ),
    report_date: asDateOnly(
      acc.date_reported ?? acc['REPORTED-DT'] ?? acc.DATE_REPORTED ?? acc.report_date
    ),
    closed_date: asDateOnly(
      acc.closed_date ?? acc['CLOSED-DT'] ?? acc.CLOSED_DATE
    ),
    installment_amt: acc.installment_amt || acc['INSTALLMENT-AMT'] || null,
    ownership_ind: acc.ownership_ind || acc['OWNERSHIP-TYPE'] || null,
    repayment_tenure:
      asNumber(acc.repayment_tenure ?? acc['REPAYMENT-TENURE'], null) || null,
    interest_rate: asNumber(acc.interest_rate ?? acc['INTEREST-RATE'], null),
    obligation: asNumber(acc.obligation ?? acc.OBLIGATION, null),
    suit_filed:
      /suit\s*filed/i.test(
        String(acc.suit_filed_wilful_default_status || acc['SUIT-FILED-WILFUL-DEFAULT-STATUS'] || '')
      ) &&
      !/no\s*suit/i.test(
        String(acc.suit_filed_wilful_default_status || acc['SUIT-FILED-WILFUL-DEFAULT-STATUS'] || '')
      ),
    payment_history: paymentHistory,
  };
}

function mapScoreTrends(report) {
  // B2C uses TRENDS with DATES/VALUES; legacy uses trends / SCORE_TRENDS
  const trends =
    report.TRENDS ||
    report.trends ||
    report.SCORE_TRENDS ||
    report.score_trends ||
    null;
  if (!trends) return null;
  if (Array.isArray(trends.values) || Array.isArray(trends.dates)) {
    return trends;
  }
  const datesRaw = String(trends.DATES || trends.dates || '').trim();
  const valuesRaw = String(trends.VALUES || trends.values || '').trim();
  if (!datesRaw && !valuesRaw) return trends;
  const dates = datesRaw ? datesRaw.split('|').filter(Boolean) : [];
  const values = valuesRaw
    ? valuesRaw.split('|').map((v) => Number(String(v).replace(/,/g, ''))).filter((n) => Number.isFinite(n))
    : [];
  const latest = values[0] ?? null;
  const at3 = values[Math.min(2, values.length - 1)] ?? null;
  const at6 = values[Math.min(5, values.length - 1)] ?? null;
  const at12 = values[Math.min(11, values.length - 1)] ?? null;
  return {
    name: trends.NAME || trends.name || 'SCORE-HISTORY',
    dates,
    values,
    score_type: trends.RESERVED1 || trends.reserved1 || trends.score_type || null,
    trend_3m: latest != null && at3 != null ? latest - at3 : null,
    trend_6m: latest != null && at6 != null ? latest - at6 : null,
    trend_12m: latest != null && at12 != null ? latest - at12 : null,
  };
}

function mapIdentityVariations(report) {
  // v1.1 DEMOGS.VARIATIONS[] with TYPE NAME-VARIATIONS etc.
  const demogs = report.DEMOGS || report.demogs;
  if (demogs?.VARIATIONS && Array.isArray(demogs.VARIATIONS)) {
    const byType = {};
    for (const block of demogs.VARIATIONS) {
      const type = String(block.TYPE || block.type || '').toUpperCase();
      byType[type] = block.VARIATION || block.variation || [];
    }
    const pick = (list) =>
      (Array.isArray(list) ? list : []).map((v) => ({
        value: v.VALUE ?? v.value ?? v,
        reported_date: v['REPORTED-DT'] || v.reported_date || v.REPORTED_DATE || null,
      }));
    return {
      names: pick(byType['NAME-VARIATIONS']),
      addresses: pick(byType['ADDRESS-VARIATIONS']),
      phones: pick(byType['PHONE-VARIATIONS'] || byType['PHONE-NUMBER-VARIATIONS']),
      emails: pick(byType['EMAIL-VARIATIONS']),
      pans: pick(byType['PAN-VARIATIONS']),
      dobs: pick(byType['DOB-VARIATIONS'] || byType['DATE-OF-BIRTH-VARIATIONS']),
      voterIds: pick(byType['VOTERID-VARIATIONS'] || byType['VOTER-ID-VARIATIONS']),
      employers: [],
    };
  }

  const piv =
    report.personal_info_variation ||
    report.VARIATIONS ||
    report.identity_variations ||
    null;
  if (!piv || typeof piv !== 'object') return null;

  const pick = (node) => {
    const list = node?.variation || node?.variations || node;
    if (!Array.isArray(list)) return [];
    return list.map((v) => ({
      value: v.value ?? v.VALUE ?? v,
      reported_date: v.reported_date || v.REPORTED_DATE || null,
    }));
  };

  return {
    names: pick(piv.name_variations),
    addresses: pick(piv.address_variations),
    phones: pick(piv.phone_number_variations),
    emails: pick(piv.email_variations),
    pans: pick(piv.pan_variations),
    dobs: pick(piv.date_of_birth_variations),
    voterIds: pick(piv.voter_id_variations || piv.voterid_variations),
    employers: [],
  };
}

function countInquiriesByWindow(history, days) {
  const list = Array.isArray(history) ? history : [];
  const now = Date.now();
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  return list.filter((h) => {
    const d = parseDdMmYyyy(
      h.inquiry_date || h['INQUIRY-DATE'] || h['INQUIRY-DT'] || h.INQUIRY_DATE || h.date
    );
    return d && d.getTime() >= cutoff;
  }).length;
}

/**
 * @returns {{
 *   mapped: object,
 *   resultCode: number|null,
 *   resultPdfUrl: string|null,
 *   hasResultJson: boolean,
 *   hasResultPdf: boolean,
 *   tradelines: object[]
 * }}
 */
function mapDigitapCrifResponse(vendorResponse, meta = {}) {
  const resultCode = Number(
    vendorResponse?.result_code ?? vendorResponse?.RESULT_CODE ?? vendorResponse?.code ?? NaN
  );
  const { result, resultJson, resultPdf } = unwrapResultJson(vendorResponse);
  const report = getCreditReport(resultJson);

  const tradelines = collectAccounts(report).map(mapTradeline);
  const active = tradelines.filter((t) => t.status === 'active');
  const closed = tradelines.filter((t) => t.status === 'closed');
  const overdue = tradelines.filter((t) => t.dpd > 0 || t.overdue_amount > 0 || t.write_off);
  const score = pickScore(report);

  const summary =
    report.account_summary ||
    report.ACCOUNT_SUMMARY ||
    report['ACCOUNTS-SUMMARY'] ||
    {};
  const derived = summary.derived_attributes || summary.DERIVED_ATTRIBUTES || summary['DERIVED-ATTRIBUTES'] || {};
  const primary =
    summary.primary_accounts_summary ||
    summary.PRIMARY_ACCOUNTS_SUMMARY ||
    summary['PRIMARY-ACCOUNTS-SUMMARY'] ||
    {};
  const performAttrs = summary['PERFORM-ATTRIBUTES'] || summary.PERFORM_ATTRIBUTES || [];
  const performMap = {};
  if (Array.isArray(performAttrs)) {
    for (const a of performAttrs) {
      const k = a['ATTR-NAME'] || a.ATTR_NAME || a.name;
      if (k) performMap[k] = a['ATTR-VALUE'] ?? a.ATTR_VALUE ?? a.value;
    }
  }

  const totalLimit =
    asNumber(primary.primary_sanctioned_amount ?? primary['TOTAL-SANCTIONED-AMT'], 0) ||
    asNumber(primary['PRIMARY-SANCTIONED-AMOUNT'], 0) ||
    tradelines.reduce((s, t) => s + (t.sanctioned_amount || 0), 0);
  const totalOutstanding =
    asNumber(
      primary.primary_current_balance ??
        primary['TOTAL-CURRENT-BALANCE'] ??
        primary['PRIMARY-CURRENT-BALANCE'] ??
        primary['CURRENT-BALANCE-UNSECURED'],
      0
    ) || tradelines.reduce((s, t) => s + (t.current_balance || 0), 0);
  const utilization =
    totalLimit > 0 ? Number(((totalOutstanding / totalLimit) * 100).toFixed(2)) : 0;
  const maxDpd = tradelines.reduce((m, t) => Math.max(m, t.dpd || 0), 0);

  const inquiryHistory =
    report.inquiry_history?.history ||
    report.inquiry_history ||
    report['INQUIRY-HISTORY']?.HISTORY ||
    report['INQUIRY-HISTORY']?.history ||
    report['INQUIRY-HISTORY'] ||
    report.INQUIRY_HISTORY ||
    [];
  const inquiriesList = Array.isArray(inquiryHistory) ? inquiryHistory : [];

  const inquiries6 =
    asNumber(derived.inquiries_in_last_six_months, null) ??
    asNumber(derived['INQUIRIES-IN-LAST-SIX-MONTHS'] ?? derived['INQURIES-IN-LAST-SIX-MONTHS'], null) ??
    asNumber(performMap['INQUIRIES-IN-LAST-SIX-MONTHS'], null) ??
    asNumber(
      report.TOTAL_CAPS_LAST_180_DAYS ??
        report.inquiries_6m ??
        report.ENQUIRIES_LAST_6_MONTHS ??
        report?.CAPS_SUMMARY?.TOTAL_CAPS_LAST_180_DAYS,
      null
    ) ??
    countInquiriesByWindow(inquiriesList, 180);

  const inquiries12 =
    asNumber(
      report.TOTAL_CAPS_LAST_365_DAYS ??
        report.inquiries_12m ??
        report.ENQUIRIES_LAST_12_MONTHS,
      null
    ) ?? countInquiriesByWindow(inquiriesList, 365);

  const inquiries30 =
    asNumber(report.TOTAL_CAPS_LAST_30_DAYS, null) ?? countInquiriesByWindow(inquiriesList, 30);

  const historyYears = asNumber(
    derived.length_of_credit_history_year ?? performMap['LENGTH-OF-CREDIT-HISTORY-YEAR'],
    0
  );
  const historyMonthsPart = asNumber(
    derived.length_of_credit_history_month ?? performMap['LENGTH-OF-CREDIT-HISTORY-MONTH'],
    0
  );
  const creditHistoryMonths =
    asNumber(report.CREDIT_HISTORY_MONTHS, null) ??
    (historyYears * 12 + historyMonthsPart || null);

  const totalAccounts =
    asNumber(primary.primary_number_of_accounts ?? primary['PRIMARY-NUMBER-OF-ACCOUNTS'] ?? primary['NUMBER-OF-ACCOUNTS'], 0) ||
    tradelines.length;
  const activeAccounts =
    asNumber(primary.primary_active_number_of_accounts ?? primary['PRIMARY-ACTIVE-NUMBER-OF-ACCOUNTS'] ?? primary['ACTIVE-ACCOUNTS'], 0) ||
    active.length;
  const overdueAccounts =
    asNumber(primary.primary_overdue_number_of_accounts ?? primary['PRIMARY-OVERDUE-NUMBER-OF-ACCOUNTS'] ?? primary['OVERDUE-ACCOUNTS'], 0) ||
    overdue.length;
  const securedCount =
    asNumber(primary.primary_secured_number_of_accounts ?? primary['PRIMARY-SECURED-NUMBER-OF-ACCOUNTS'] ?? primary['SECURED-ACCOUNTS'], 0) ||
    tradelines.filter((t) => t.secured).length;
  const unsecuredCount =
    asNumber(primary.primary_unsecured_number_of_accounts ?? primary['PRIMARY-UNSECURED-NUMBER-OF-ACCOUNTS'] ?? primary['UNSECURED-ACCOUNTS'], 0) ||
    tradelines.filter((t) => !t.secured).length;

  const settlements = tradelines.filter((t) => t.settlement).length;
  const writeoffs = tradelines.filter((t) => t.write_off).length;
  const late = tradelines.filter((t) => t.dpd > 0).length;

  const scoreTrends = mapScoreTrends(report);
  const identityVariations = mapIdentityVariations(report);
  const scoreType =
    report.scores?.score_type ||
    report.scores?.SCORE_TYPE ||
    (Array.isArray(report.SCORE) && report.SCORE[0]?.NAME) ||
    null;

  const now = new Date();
  const mapped = {
    cibil_score: resultCode === 102 ? null : score,
    score_date:
      asDateOnly(report.SCORE_DATE || report.score_date || report.scores?.score_date) ||
      now.toISOString().slice(0, 10),
    score_type: scoreType,
    total_accounts: totalAccounts || tradelines.length,
    active_accounts: activeAccounts,
    closed_accounts: asNumber(primary.primary_closed_number_of_accounts, closed.length) || closed.length,
    total_credit_limit: totalLimit,
    total_outstanding: totalOutstanding,
    credit_utilization_percent: utilization,
    total_overdue_amount: tradelines.reduce((s, t) => s + (Number(t.overdue_amount) || 0), 0),
    overdue_accounts_count: overdueAccounts,
    days_past_due: maxDpd,
    hard_inquiries_6months: inquiries6 || 0,
    hard_inquiries_12months: inquiries12 || inquiries6 || 0,
    inquiries_last_30_days: inquiries30 || 0,
    oldest_account_date: tradelines.map((t) => t.open_date).filter(Boolean).sort()[0] || null,
    newest_account_date:
      tradelines.map((t) => t.open_date).filter(Boolean).sort().slice(-1)[0] || null,
    credit_history_length_months: creditHistoryMonths || 0,
    total_loans: tradelines.length,
    secured_loans: securedCount,
    unsecured_loans: unsecuredCount,
    // No loans = no repayment track record; 100% would read as a perfect history
    on_time_payments_percent: tradelines.length ? Math.max(0, 100 - late * 5) : null,
    late_payments_count: late,
    defaults_count: writeoffs,
    settlements_count: settlements,
    report_id: meta.providerRequestId || vendorResponse?.request_id || `DIGITAP-CRIF-${Date.now()}`,
    report_date: now.toISOString().slice(0, 10),
    report_fetched_via: 'digitap_credit_analytics',
    provider: 'digitap_crif',
    provider_result_code: Number.isFinite(resultCode) ? resultCode : null,
    provider_request_id: meta.providerRequestId || vendorResponse?.request_id || null,
    client_ref_num: meta.clientRefNum || vendorResponse?.client_ref_num || null,
    http_status: meta.httpStatus || null,
    is_verified: resultCode === 101 ? 1 : 0,
    verification_status:
      resultCode === 101
        ? 'verified'
        : resultCode === 102
          ? 'no_record'
          : resultCode === 103
            ? 'name_not_found'
            : 'pending',
    has_active_npa: writeoffs > 0 || maxDpd >= 90,
    is_new_to_credit: resultCode === 102 || score == null,
    expires_at: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    raw_report_json: vendorResponse,
    tradelines,
    score_trends: scoreTrends,
    identity_variations: identityVariations,
    inquiry_history: inquiriesList,
    customer_identity: report.customer_identity || null,
    employment_details:
      report.employment_details || report['EMPLOYMENT-DETAILS'] || null,
  };

  const hasResultJson =
    resultJson &&
    typeof resultJson === 'object' &&
    !resultJson._unparsed &&
    Object.keys(resultJson).length > 0 &&
    (score != null || tradelines.length > 0 || resultCode === 102 || resultCode === 103);

  const hasResultPdf = Boolean(resultPdf && String(resultPdf).trim());

  return {
    mapped,
    resultCode: Number.isFinite(resultCode) ? resultCode : null,
    resultPdfUrl: hasResultPdf ? String(resultPdf).trim() : null,
    hasResultJson,
    hasResultPdf,
    tradelines,
    resultEnvelope: result,
    creditReport: report,
  };
}

module.exports = {
  mapDigitapCrifResponse,
  unwrapResultJson,
  getCreditReport,
  pickScore,
  collectAccounts,
  mapTradeline,
  parseWorstDpdFromHistory,
  mapScoreTrends,
  mapIdentityVariations,
};
