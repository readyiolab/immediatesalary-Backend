'use strict';
/**
 * Fast sync bank statement lender analyzer (AA type-1 transactions).
 * No PDF OCR, no external API — pure CPU on already-fetched DigiTap AA rows.
 */

const { analyze } = require('./analyzer');
const { parseNarration } = require('./narration');
const { classifyVpa } = require('./vpa');
const { indiaCivilDate } = require('../../../utils/date/indiaCalendar');

const MAX_TXNS = 5000;
const DEFAULT_ROW_SAMPLE = 200;
const UNRESOLVED_TOP_N = 25;
const LOAN_EVENTS_CAP = 400;

const LOAN_EVENT_TYPES = new Set([
  'DISBURSAL',
  'REPAYMENT',
  'LENDER_FEE',
  'LENDER_REFUND',
  'LENDER_SMALL_CREDIT_REFUND_OR_OTHER',
  'CARD_BILL_PAYMENT',
  'CARD_REFUND',
  'ECS_RETURN_CHARGE',
  'ENACH_DEBIT_UNRESOLVED',
  'POSSIBLE_DISBURSAL_UNRESOLVED',
  'POSSIBLE_REPAYMENT_UNRESOLVED',
]);

const TYPE_LABEL = {
  LENDER: 'Loan',
  P2P: 'P2P loan',
  BNPL: 'Pay-later',
  SFB: 'Small finance bank',
  CARD: 'Credit card',
  SALARY_ADVANCE: 'Salary advance',
  BUREAU: 'Credit report',
};

function toAnalyzerTransactions(txns) {
  if (!Array.isArray(txns) || !txns.length) return [];

  let list = txns;
  if (list.length > MAX_TXNS) {
    list = list.slice(-MAX_TXNS);
  }

  return list
    .map((t) => {
      if (!t || typeof t !== 'object') return null;
      const narration = String(t.Narration || t.narration || '').trim();
      if (!narration) return null;

      let dateStr = t.Date || t.date || null;
      if (dateStr instanceof Date) {
        dateStr = indiaCivilDate(dateStr);
      } else if (dateStr != null) {
        dateStr = String(dateStr).slice(0, 10);
      }
      if (!dateStr || dateStr.length < 8) return null;

      const amount = Number(t.Amount != null ? t.Amount : t.amount);
      if (!Number.isFinite(amount)) return null;

      const balance =
        t.Balance != null
          ? Number(t.Balance)
          : t.balance != null
            ? Number(t.balance)
            : null;

      return {
        Date: dateStr,
        Amount: amount,
        Balance: Number.isFinite(balance) ? balance : null,
        Narration: narration,
      };
    })
    .filter(Boolean);
}

function friendlyType(type) {
  if (!type) return 'Other';
  return TYPE_LABEL[type] || type;
}

function buildLoanEvents(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  return rows
    .filter((r) => LOAN_EVENT_TYPES.has(r.event))
    .map((r) => {
      const amt = Math.abs(Number(r.amount) || 0);
      const isCredit = Number(r.amount) > 0 || r.direction === 'CREDIT';
      return {
        date: r.date,
        what: r.clean_narration || r.raw_narration || '',
        lender: r.lender || null,
        event: r.event,
        credit: isCredit ? amt : null,
        debit: isCredit ? null : amt,
        channel: r.channel || null,
        payee_vpa: r.payee_vpa || '',
        vpa_type: r.vpa_type || 'NONE',
        payee_mobile: r.payee_mobile || '',
        vpa_handle: r.vpa_handle || '',
        lender_basis: r.lender_basis || null,
      };
    })
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, LOAN_EVENTS_CAP);
}

function buildVpaSummary(rows) {
  const counts = { business: 0, masked: 0, mobile: 0, none: 0 };
  for (const r of rows || []) {
    if (r.vpa_type === 'BUSINESS_HANDLE') counts.business += 1;
    else if (r.vpa_type === 'MASKED') counts.masked += 1;
    else if (r.vpa_type === 'MOBILE_BASED') counts.mobile += 1;
    else counts.none += 1;
  }
  return counts;
}

function buildPlainSummary(summary, lendersWithDisbursal, repaymentsOnly, vpaSummary) {
  const s = summary || {};
  const lines = [];
  const withMoneyIn = lendersWithDisbursal.length;
  const repayOnly = repaymentsOnly.length;
  const stack30 = Number(s.distinct_lenders_disbursing_30d) || 0;
  const stack90 = Number(s.distinct_lenders_disbursing_90d) || 0;
  const ecs = Number(s.ecs_return_charges) || 0;
  const enach = Number(s.unresolved_enach_debits) || 0;

  if (withMoneyIn > 0) {
    lines.push(`Found loan activity with ${withMoneyIn} lenders who sent money into this account.`);
  } else if (repayOnly > 0) {
    lines.push(`No clear loan credits found; saw repayments or card/bill payments to ${repayOnly} parties.`);
  } else {
    lines.push('No clear lender loan activity found in these transactions.');
  }

  if (stack30 > 0) {
    lines.push(
      `In the last 30 days, money came in from ${stack30} different lenders${stack90 > stack30 ? ` (${stack90} in the last 90 days)` : ''}.`
    );
  }

  if (Number(s.total_disbursed) > 0) {
    lines.push(
      `Total money received from lenders: ₹${Number(s.total_disbursed).toLocaleString('en-IN')} across ${Number(s.disbursal_count) || 0} credits.`
    );
  }
  if (Number(s.total_repaid) > 0) {
    lines.push(
      `Total money paid back to lenders/cards: ₹${Number(s.total_repaid).toLocaleString('en-IN')} across ${Number(s.repayment_count) || 0} debits.`
    );
  }

  if (ecs > 0) {
    lines.push(`${ecs} bounce / failed auto-debit charge${ecs === 1 ? '' : 's'} found.`);
  }
  if (enach > 0) {
    lines.push(`${enach} auto-debit${enach === 1 ? '' : 's'} still need a clear lender name — please review.`);
  }

  const vs = vpaSummary || {};
  const upiTotal = (vs.business || 0) + (vs.masked || 0) + (vs.mobile || 0);
  if (upiTotal > 0) {
    lines.push(
      `UPI rows: ${vs.business || 0} business handles, ${vs.masked || 0} masked, ${vs.mobile || 0} mobile.`
    );
  }

  return lines;
}

function mapLenderRow(l) {
  return {
    lender: l.lender,
    type: l.type,
    type_label: friendlyType(l.type),
    disbursals: l.disbursals || 0,
    disbursed: l.disbursed || 0,
    repayments: l.repayments || 0,
    repaid: l.repaid || 0,
    fees: l.fees || 0,
    net_position: l.net_position,
    first: l.first || null,
    last: l.last || null,
    vpas: Array.isArray(l.vpas) ? l.vpas : [],
  };
}

function compactResult(full, opts = {}) {
  const rowLimit = opts.includeRows === false ? 0 : Number(opts.includeRows ?? DEFAULT_ROW_SAMPLE);
  const unresolved = (full.unresolved || []).slice(0, UNRESOLVED_TOP_N);
  const allLenders = (full.lenders || []).map(mapLenderRow);
  const lendersWithDisbursal = allLenders.filter((l) => (l.disbursals || 0) > 0 || (l.disbursed || 0) > 0);
  const repaymentsOnly = allLenders.filter((l) => (l.disbursals || 0) === 0 && (l.disbursed || 0) === 0);

  const vpaSummary = buildVpaSummary(full.rows || []);
  const loanEvents = buildLoanEvents(full.rows || []);
  const plainSummary = buildPlainSummary(full.summary, lendersWithDisbursal, repaymentsOnly, vpaSummary);

  const mandates = (full.mandates || []).map((m) => ({
    ...m,
    plain: `Auto-debit via ${m.via || 'payment gateway'}${m.hint && m.hint !== '0000' ? ` (hint: ${m.hint})` : ''} — lender name unclear`,
  }));

  const out = {
    summary: full.summary || {},
    plain_summary: plainSummary,
    vpa_summary: vpaSummary,
    lenders: allLenders,
    lenders_with_disbursal: lendersWithDisbursal,
    repayments_only: repaymentsOnly,
    loan_events: loanEvents,
    mandates,
    unresolved,
  };
  if (rowLimit > 0 && Array.isArray(full.rows) && full.rows.length) {
    out.sample_rows = full.rows.slice(-rowLimit);
  }
  return out;
}

/**
 * @param {Array<object>} txns type1 / ui recent_transactions
 * @param {string} [customerName]
 * @param {{ includeRows?: number|false }} [opts]
 * @returns {object|null} compact lender_analysis
 */
function analyzeBankTransactions(txns, customerName = '', opts = {}) {
  const adapted = toAnalyzerTransactions(txns);
  if (!adapted.length) return null;
  const full = analyze(adapted, customerName || '');
  return compactResult(full, opts);
}

/**
 * Attach compact lender_analysis onto an aaReport that already has ui.recent_transactions.
 * Mutates and returns aaReport; also merges stacking/ECS into flagged_categories_found.
 */
function attachLenderAnalysisToAaReport(aaReport, customerName = '', opts = {}) {
  if (!aaReport || typeof aaReport !== 'object') return aaReport;
  if (aaReport.lender_analysis) return aaReport;

  const txns = aaReport.ui?.recent_transactions;
  const compact = analyzeBankTransactions(txns, customerName, opts);
  if (!compact) return aaReport;

  aaReport.lender_analysis = compact;

  const summary = compact.summary || {};
  const flagged = Array.isArray(aaReport.flagged_categories_found)
    ? [...aaReport.flagged_categories_found]
    : [];

  const stack30 = Number(summary.distinct_lenders_disbursing_30d) || 0;
  if (stack30 >= 3 && !flagged.includes('lender_stacking_30d')) {
    flagged.push('lender_stacking_30d');
  }
  if (
    (Number(summary.ecs_return_charges) || 0) > 0 &&
    !flagged.includes('ecs_return')
  ) {
    flagged.push('ecs_return');
  }
  if (
    (Number(summary.unresolved_enach_debits) || 0) > 0 &&
    !flagged.includes('unresolved_enach')
  ) {
    flagged.push('unresolved_enach');
  }

  aaReport.flagged_categories_found = flagged;
  return aaReport;
}

module.exports = {
  analyzeBankTransactions,
  attachLenderAnalysisToAaReport,
  toAnalyzerTransactions,
  parseNarration,
  classifyVpa,
  MAX_TXNS,
  LOAN_EVENT_TYPES,
};
