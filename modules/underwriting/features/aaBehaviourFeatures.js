const BOUNCE_RE = /\b(bounce|bounced|return(?:ed)?|ecs.?fail|nach.?fail|insufficient|inward.?return|cheque.?return)\b/i;
const LOAN_RE = /\b(emi|loan|nach|ecs|bajaj|earlysalary|moneyview|navi|kreditbee|payday|lending)\b/i;
const BETTING_RE = /\b(dream11|mpl|rummy|poker|casino|bet365|betting|fantasy|winzo)\b/i;

function daysAgo(asOf, days) {
  return asOf.getTime() - days * 24 * 60 * 60 * 1000;
}

function inLastDays(dateStr, asOf, days) {
  const d = new Date(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  return d.getTime() >= daysAgo(asOf, days);
}

function emptyBehaviour() {
  return {
    bounce_count_3m: null,
    avg_eod_balance: null,
    min_balance_pre_salary: null,
    loan_repayment_debits_detected: null,
    loan_app_credit_count_3m: null,
    betting_txn_flag: null,
    aa_data_freshness: null,
    aa_available: 0,
    aa_failed: 1,
    aa_age_days: null,
    aa_monthly_loan_debits: null,
  };
}

function aaBehaviourFeatures({
  available,
  failed,
  ageDays,
  transactions = [],
  monthly = [],
  salaryTransactions = [],
  asOf = new Date(),
}) {
  if (!available) return emptyBehaviour();

  const recent = transactions.filter((tx) => inLastDays(tx.date, asOf, 92));
  const bounceCount = recent.filter(
    (tx) => BOUNCE_RE.test(String(tx.narration || '')) || BOUNCE_RE.test(String(tx.mode || ''))
  ).length;

  const eod = monthly
    .map((m) => (m.eod_balance == null ? null : Number(m.eod_balance)))
    .filter((n) => Number.isFinite(n));
  const avgEod = eod.length ? eod.reduce((s, n) => s + n, 0) / eod.length : null;

  const salaryKeys = new Set(
    (salaryTransactions || []).map((tx) => `${String(tx.date).slice(0, 10)}|${Number(tx.amount)}`)
  );
  const preBalances = [];
  for (const tx of transactions) {
    const key = `${String(tx.date).slice(0, 10)}|${Number(tx.amount)}`;
    if (!salaryKeys.has(key)) continue;
    if (tx.balance == null || !Number.isFinite(Number(tx.amount))) continue;
    preBalances.push(Number(tx.balance) - Number(tx.amount));
  }

  const loanDebits = transactions.filter(
    (tx) => Number(tx.amount) < 0 && LOAN_RE.test(String(tx.narration || ''))
  );
  const loanCredits3m = transactions.filter(
    (tx) => inLastDays(tx.date, asOf, 92)
      && Number(tx.amount) > 0
      && LOAN_RE.test(String(tx.narration || ''))
  );
  const monthSpan = Math.max(1, new Set(transactions.map((tx) => String(tx.date || '').slice(0, 7)).filter(Boolean)).size);
  const loanDebitSum = loanDebits.reduce((s, tx) => s + Math.abs(Number(tx.amount || 0)), 0);

  return {
    bounce_count_3m: bounceCount,
    avg_eod_balance: avgEod == null ? null : Math.round(avgEod * 100) / 100,
    min_balance_pre_salary: preBalances.length ? Math.min(...preBalances) : null,
    loan_repayment_debits_detected: loanDebits.length > 0 ? 1 : 0,
    loan_app_credit_count_3m: loanCredits3m.length,
    betting_txn_flag: transactions.some((tx) => BETTING_RE.test(String(tx.narration || ''))) ? 1 : 0,
    aa_data_freshness: ageDays == null ? null : ageDays,
    aa_available: failed ? 0 : 1,
    aa_failed: failed ? 1 : 0,
    aa_age_days: ageDays == null ? null : ageDays,
    aa_monthly_loan_debits: Math.round((loanDebitSum / monthSpan) * 100) / 100,
  };
}

module.exports = { aaBehaviourFeatures, emptyBehaviour };
