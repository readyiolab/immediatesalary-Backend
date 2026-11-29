/**
 * Map Digitap Account Aggregator type1 reports
 * (banks[].accounts[].transactions) into analyser-shaped JSON + thin AA metrics + UI tables.
 */

const { indiaCivilDate } = require('../../../utils/date/indiaCalendar');

function num(v, fallback = null) {
  if (v == null || v === '') return fallback;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : fallback;
}

function parseDate(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function monthKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function maskTail(s, keep = 4) {
  const str = String(s || '');
  if (str.length <= keep) return '****';
  return `${'*'.repeat(Math.max(2, str.length - keep))}${str.slice(-keep)}`;
}

function isType1AaReport(raw) {
  if (!raw || typeof raw !== 'object') return false;
  if (String(raw.source_of_data || '').toLowerCase() === 'accountaggregator') return true;
  if (Array.isArray(raw.banks) && raw.banks.some((b) => Array.isArray(b.accounts))) return true;
  const nested = raw.report || raw.data || raw.model;
  if (nested && nested !== raw) return isType1AaReport(nested);
  return false;
}

function unwrapRoot(raw) {
  if (!raw || typeof raw !== 'object') return {};
  if (Array.isArray(raw.banks)) return raw;
  if (raw.report && typeof raw.report === 'object') return unwrapRoot(raw.report);
  if (raw.data && typeof raw.data === 'object') return unwrapRoot(raw.data);
  if (raw.model && typeof raw.model === 'object') return unwrapRoot(raw.model);
  return raw;
}

const BOUNCE_RE = /\b(bounce|bounced|return(?:ed)?|ecs.?fail|nach.?fail|insufficient|i\/w|inward.?return|cheque.?return)\b/i;
const PAYDAY_RE = /\b(payday|short.?term.?loan|cash.?loan|instant.?loan|lending|loan.?app)\b/i;
const COLLECTION_RE = /\b(collection|recovery|npa|overdue.?emi|legal.?notice)\b/i;
const SALARY_RE = /\b(salary|sal\b|payroll|wages|neft.*sal|imps.*sal|employer)\b/i;

/**
 * @param {object} rawReport
 * @param {{ lookbackMonths?: number }} [opts]
 */
function mapDigitapAaType1(rawReport, opts = {}) {
  const root = unwrapRoot(rawReport);
  const lookbackMonths = Math.max(
    1,
    num(opts.lookbackMonths, null) ||
      num(root.duration_in_month, null) ||
      6
  );

  const accounts = [];
  const transactions = [];

  for (const bank of root.banks || []) {
    const bankName = bank.bank || bank.bank_name || bank.source_bank_id || 'Bank';
    for (const acc of bank.accounts || []) {
      const holders = acc.customer_info?.holders || [];
      const holder = holders[0] || {};
      accounts.push({
        bank: bankName,
        account_number: maskTail(acc.account_number, 4),
        account_type: String(acc.account_type || '').replace(/\*/g, '') || '—',
        ifsc: maskTail(acc.ifsc_code, 4),
        current_balance: num(acc.current_balance, 0),
        opening_date: acc.opening_date || null,
        account_status: String(acc.account_status || '').replace(/\*/g, '') || '—',
        holder_name: holder.name || null,
        location: acc.location || null,
      });

      for (const tx of acc.transactions || []) {
        const amount = num(tx.amount, 0);
        const date = parseDate(tx.date || tx.transaction_timestamp);
        if (!date) continue;
        transactions.push({
          date,
          amount,
          balance: num(tx.balance, null),
          narration: String(tx.narration || ''),
          mode: String(tx.mode_from_source || ''),
          reference: String(tx.reference || tx.transaction_id || ''),
          bank: bankName,
          account_number: maskTail(acc.account_number, 4),
        });
      }
    }
  }

  transactions.sort((a, b) => a.date - b.date);

  const endDate =
    parseDate(root.statement_end_date) ||
    parseDate(root.end_date) ||
    (transactions.length ? transactions[transactions.length - 1].date : new Date());
  const startCutoff = new Date(endDate);
  startCutoff.setMonth(startCutoff.getMonth() - lookbackMonths);

  const inWindow = transactions.filter((t) => t.date >= startCutoff && t.date <= endDate);

  const byMonth = new Map();
  for (const t of inWindow) {
    const key = monthKey(t.date);
    if (!byMonth.has(key)) {
      byMonth.set(key, {
        month: key,
        total_credits: 0,
        total_debits: 0,
        credit_count: 0,
        debit_count: 0,
        balances: [],
        net_cash_flow: 0,
      });
    }
    const m = byMonth.get(key);
    if (t.amount >= 0) {
      m.total_credits += t.amount;
      m.credit_count += 1;
    } else {
      m.total_debits += Math.abs(t.amount);
      m.debit_count += 1;
    }
    if (t.balance != null) m.balances.push(t.balance);
    m.net_cash_flow += t.amount;
  }

  const monthly_breakup = [...byMonth.keys()]
    .sort()
    .map((key) => {
      const m = byMonth.get(key);
      const avgBal = m.balances.length
        ? m.balances.reduce((s, v) => s + v, 0) / m.balances.length
        : null;
      return {
        month: key,
        total_credits: Math.round(m.total_credits * 100) / 100,
        total_debits: Math.round(m.total_debits * 100) / 100,
        credit_count: m.credit_count,
        debit_count: m.debit_count,
        avg_balance: avgBal != null ? Math.round(avgBal * 100) / 100 : null,
        eod_balance: m.balances.length ? m.balances[m.balances.length - 1] : null,
        net_cash_flow: Math.round(m.net_cash_flow * 100) / 100,
      };
    });

  const allBalances = inWindow.map((t) => t.balance).filter((b) => b != null);
  const avg_balance = allBalances.length
    ? Math.round((allBalances.reduce((s, v) => s + v, 0) / allBalances.length) * 100) / 100
    : accounts.reduce((s, a) => s + (a.current_balance || 0), 0) / Math.max(1, accounts.length);

  const bounce_count = inWindow.filter(
    (t) => BOUNCE_RE.test(t.narration) || BOUNCE_RE.test(t.mode)
  ).length;

  const negDaySet = new Set();
  for (const t of inWindow) {
    if (t.balance != null && t.balance < 0) {
      negDaySet.add(indiaCivilDate(t.date));
    }
  }
  const negative_balance_days = negDaySet.size;

  const creditBuckets = new Map();
  for (const t of inWindow) {
    if (t.amount < 2000) continue;
    const bucket = Math.round(t.amount / 500) * 500;
    if (!creditBuckets.has(bucket)) creditBuckets.set(bucket, []);
    creditBuckets.get(bucket).push(t);
  }

  let bestSalary = null;
  for (const [bucket, txs] of creditBuckets.entries()) {
    const months = new Set(txs.map((t) => monthKey(t.date)));
    const salaryish = txs.some((t) => SALARY_RE.test(t.narration));
    const score = months.size * 10 + (salaryish ? 20 : 0) + Math.min(txs.length, 12);
    if (!bestSalary || score > bestSalary.score) {
      bestSalary = { bucket, txs, months, salaryish, score };
    }
  }

  const salaryMonths = bestSalary?.months?.size || 0;
  const salaryDetected = salaryMonths >= 2 || Boolean(bestSalary?.salaryish && salaryMonths >= 1);
  const estimated_monthly_income = salaryDetected
    ? Math.round((bestSalary.bucket || 0) * 100) / 100
    : (() => {
        const monthlyCredits = monthly_breakup.map((m) => m.total_credits).filter((v) => v > 0);
        if (!monthlyCredits.length) return 0;
        const sorted = [...monthlyCredits].sort((a, b) => a - b);
        return Math.round(sorted[Math.floor(sorted.length / 2)] * 100) / 100;
      })();

  const salary_credit_consistency_pct = Math.round(
    Math.min(100, (salaryMonths / lookbackMonths) * 100)
  );

  const flagged_categories_found = [];
  if (inWindow.some((t) => PAYDAY_RE.test(t.narration))) flagged_categories_found.push('payday_loan');
  if (inWindow.some((t) => COLLECTION_RE.test(t.narration))) flagged_categories_found.push('collection');
  if (bounce_count > 0) flagged_categories_found.push('bounce');

  const salaryTx = salaryDetected
    ? bestSalary.txs.map((t) => ({
        amount: t.amount,
        date: indiaCivilDate(t.date),
        narration: t.narration,
      }))
    : [];

  const paydayRaw = inWindow.filter((t) => PAYDAY_RE.test(t.narration));
  const paydayTx = paydayRaw.map((t) => ({
    amount: t.amount,
    date: indiaCivilDate(t.date),
    narration: t.narration,
  }));

  const analyticsPayload = {
    source_shape: 'digitap_aa_type1',
    statement_months: lookbackMonths,
    statement_start_date: root.statement_start_date || root.start_date || null,
    statement_end_date: root.statement_end_date || root.end_date || null,
    summary: {
      salary: {
        detected: salaryDetected,
        count: salaryTx.length,
        average_amount: estimated_monthly_income || null,
        total_amount: salaryTx.reduce((s, t) => s + t.amount, 0),
        months_covered: salaryMonths,
        transactions: salaryTx,
      },
      inward_bounce: {
        count: bounce_count,
        detected: bounce_count > 0,
      },
      payday_loans: {
        detected: flagged_categories_found.includes('payday_loan'),
        count: paydayTx.length,
        transactions: paydayTx,
      },
    },
    analytics: {
      propensity_to_save: {
        raw_metrics: {
          monthly_income: estimated_monthly_income,
          avg_balance,
        },
      },
      financial_discipline: {
        raw_metrics: {
          total_bounces: bounce_count,
          negative_balance_days,
        },
      },
      debt_service_capacity: {
        raw_metrics: {
          monthly_income: estimated_monthly_income,
        },
      },
    },
    fraud_analysis: {
      flagged_categories: flagged_categories_found.map((c) => ({ name: c })),
    },
    monthly_breakup,
    avg_balance,
    bounce_count,
    negative_balance_days,
    estimated_monthly_income,
    salary_credit_consistency_pct,
  };

  const aaReportSubset = {
    avg_balance,
    bounce_count,
    negative_balance_days,
    salary_credit_consistency_pct,
    flagged_categories_found,
    estimated_monthly_income,
    total_transaction_count: inWindow.length,
  };

  const recentTxns = [...inWindow]
    .reverse()
    .map((t) => ({
      date: indiaCivilDate(t.date),
      amount: t.amount,
      balance: t.balance,
      narration: t.narration,
      bank: t.bank,
      account_number: t.account_number,
    }));

  return {
    ready: accounts.length > 0 && (transactions.length > 0 || avg_balance != null),
    analyticsPayload,
    aaReportSubset,
    ui: {
      accounts,
      monthly: monthly_breakup,
      recent_transactions: recentTxns,
      salary_transactions: salaryTx,
      salary_summary: {
        detected: salaryDetected,
        count: salaryTx.length,
        average_amount: estimated_monthly_income || null,
        months_covered: salaryMonths,
      },
      payday_transactions: paydayTx,
      payday_summary: {
        detected: paydayTx.length > 0,
        count: paydayTx.length,
        transactions: paydayTx,
      },
      meta: {
        client_ref_num: root.client_ref_num || null,
        request_id: root.request_id || null,
        txn_id: root.txn_id || null,
        bank_count: (root.banks || []).length,
        account_count: accounts.length,
        transaction_count: transactions.length,
        lookback_months: lookbackMonths,
        report_fetch_time: root.report_fetch_time || null,
      },
    },
  };
}

module.exports = {
  isType1AaReport,
  mapDigitapAaType1,
  unwrapRoot,
};
