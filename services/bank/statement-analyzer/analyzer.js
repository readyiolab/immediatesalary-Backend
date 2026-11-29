'use strict';
const { parseNarration, clean } = require('./narration');
const registry = require('./lenders.json');
const { classifyVpa } = require('./vpa');

const LENDERS = registry.lenders.map((l) => ({ ...l, res: l.match.map((m) => new RegExp(m, 'i')) }));
const GATEWAY_RE = new RegExp(registry.gateways.join('|'), 'i');

const LENDER_LIKE = /\b(FIN[A-Z]*|CAPITAL|LEAS[A-Z]*|CREDITS?|LOANS?|PORTFOLIOS?|INVESTMENTS?|MICRO ?CREDIT|NIDHI|SECURITIE?S?|FINCORP|FINCAP|FINLEASE)\b/i;
const LOAN_ID_REMARK = /^(L|LH|LN|ISL|SAL|ASEFC|ALW|SMVN)\d{5,}/i;

const RE = {
  disb: /DISBURS|LOAN ?DISB|PL DISB|PAYMENTDISB|LOAN ?AMT|LOAN CR/i,
  repay: /REPAY|LOAN ?REP|EMI|AUTOPAY|MANDATE ?EXE|SUBSCRIPTI|LAZYPAYREP|RELOA|DIAL4/i,
  refund: /REFUND|REVERS|CASHBACK/i,
  verify: /PENNY|ACCOUNT ?VAL|ACCOUNTVALIDATI|BENEVAL|VERIFICATION|PENNYDROP/i,
  fee: /PROCESSING|FEE|CONVENIENCE|GST|PLATFORM/i,
  bounce: /^ECSRTN/i,
};

function matchLender(hay) {
  for (const l of LENDERS) if (l.res.some((re) => re.test(hay))) return l;
  return null;
}

function resolveByPrefix(hint) {
  const h = (hint || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (h.length < 4) return null;
  const hits = LENDERS.filter((l) => l.name.toUpperCase().replace(/[^A-Z]/g, '').startsWith(h));
  return hits.length === 1 ? hits[0] : null;
}

function selfTokens(customerName) {
  return clean(customerName).toUpperCase().split(' ').filter((t) => t.length >= 4);
}

function enrich(tx, ctx) {
  const narr = clean(tx.Narration);
  const p = parseNarration(narr);
  const credit = Number(tx.Amount) > 0;
  const amt = Math.abs(Number(tx.Amount));
  const hay = `${p.counterparty_raw} ${p.vpa} ${p.remark} ${p.cp_bank} ${narr}`.toUpperCase();

  let lender = matchLender(hay);
  let basis = lender ? 'registry' : null;
  const v = classifyVpa(p.vpa);
  if (!lender && v.vpa_type === 'BUSINESS_HANDLE' && ctx.vpaMap) {
    lender = ctx.vpaMap.get(v.payee_vpa.toLowerCase()) || null;
    if (lender) basis = 'vpa-learned';
  }
  if (!lender && p.channel === 'eNACH/ACH') {
    lender = resolveByPrefix(p.remark);
    if (lender) basis = 'ach-prefix';
  }

  const viaGateway = GATEWAY_RE.test(p.counterparty_raw) || /^(ACH)/.test(narr);
  let unresolved = null;
  if (!lender) {
    const nameLike = LENDER_LIKE.test(p.counterparty_raw) || LENDER_LIKE.test(p.remark);
    const loanId = LOAN_ID_REMARK.test(p.remark) || RE.disb.test(p.remark) || /LOAN/i.test(p.remark);
    if (nameLike || loanId) unresolved = nameLike ? 'name-pattern' : 'loan-remark';
  }

  const toks = ctx.selfTokens;
  const cpU = p.counterparty_raw.toUpperCase();
  const first = (toks[0] || '').slice(0, 6);
  const isSelf = !!first && cpU.startsWith(first);

  if (isSelf) unresolved = null;
  let event = 'OTHER';
  const rem = `${p.remark} ${narr}`;
  if (RE.bounce.test(narr)) event = 'ECS_RETURN_CHARGE';
  else if (amt <= 11 && (RE.verify.test(rem) || lender || GATEWAY_RE.test(hay))) event = 'VERIFICATION_PENNY_DROP';
  else if (isSelf && !lender) event = credit ? 'SELF_TRANSFER_IN' : 'SELF_TRANSFER_OUT';
  else if (lender && lender.type === 'BUREAU') event = 'CREDIT_REPORT_PURCHASE';
  else if (lender && lender.type === 'CARD') event = credit ? 'CARD_REFUND' : 'CARD_BILL_PAYMENT';
  else if (lender) {
    if (credit) event = RE.refund.test(rem) ? 'LENDER_REFUND' : amt < 1500 ? 'LENDER_SMALL_CREDIT_REFUND_OR_OTHER' : 'DISBURSAL';
    else event = RE.fee.test(p.remark) && amt < 2000 ? 'LENDER_FEE' : 'REPAYMENT';
  } else if (unresolved) {
    event = credit ? 'POSSIBLE_DISBURSAL_UNRESOLVED' : 'POSSIBLE_REPAYMENT_UNRESOLVED';
  } else if (isSelf) event = credit ? 'SELF_TRANSFER_IN' : 'SELF_TRANSFER_OUT';
  else if (/MOBIKW|MOBIWIK/i.test(hay)) event = credit ? 'WALLET_WITHDRAWAL' : 'WALLET_TOPUP';
  else if (/RAZORPAYSOFTWARE|CASHFREE|EASEBUZZ/.test(hay) && p.channel === 'eNACH/ACH') event = 'ENACH_DEBIT_UNRESOLVED';
  else if (p.channel === 'Cash deposit') event = 'CASH_DEPOSIT';
  else if (p.channel === 'ATM') event = 'CASH_WITHDRAWAL';

  const who = lender ? lender.name : (p.counterparty_raw || p.remark || p.channel);
  const verb = {
    DISBURSAL: 'Loan disbursal from', REPAYMENT: 'Loan repayment to', LENDER_FEE: 'Fee to', LENDER_REFUND: 'Refund from',
    CARD_BILL_PAYMENT: 'Card bill payment to', CARD_REFUND: 'Refund from',
    POSSIBLE_DISBURSAL_UNRESOLVED: 'Possible loan credit from', POSSIBLE_REPAYMENT_UNRESOLVED: 'Possible loan payment to',
    SELF_TRANSFER_IN: 'Own-account transfer in from', SELF_TRANSFER_OUT: 'Own-account transfer out to',
    WALLET_TOPUP: 'Wallet top-up', WALLET_WITHDRAWAL: 'Wallet withdrawal',
    VERIFICATION_PENNY_DROP: 'Account verification (penny drop) by', ECS_RETURN_CHARGE: 'ECS/NACH return charge',
    CREDIT_REPORT_PURCHASE: 'Credit report purchase from', LENDER_SMALL_CREDIT_REFUND_OR_OTHER: 'Small credit (refund/other) from',
    ENACH_DEBIT_UNRESOLVED: 'eNACH debit (lender unresolved, mandate ' + (p.ref || '-') + ', hint: ' + (p.remark || '-') + ') via',
    CASH_DEPOSIT: 'Cash deposit', CASH_WITHDRAWAL: 'ATM cash withdrawal',
  }[event] || (credit ? 'Credit from' : 'Debit to');

  const clean_narration = ['CASH_DEPOSIT', 'CASH_WITHDRAWAL', 'ECS_RETURN_CHARGE'].includes(event)
    ? verb
    : `${verb} ${who}${viaGateway && lender && p.counterparty_raw && !LENDERS.some((l) => l === lender && matchLender(p.counterparty_raw)) ? ` (via ${p.counterparty_raw})` : ''} [${p.channel}]`;

  return {
    date: tx.Date, amount: Number(tx.Amount), direction: credit ? 'CREDIT' : 'DEBIT', balance: tx.Balance,
    channel: p.channel, event,
    lender: lender ? lender.name : null, lender_type: lender ? lender.type : null,
    lender_basis: basis, unresolved_flag: unresolved,
    counterparty_raw: p.counterparty_raw, vpa: p.vpa, remark: p.remark, ref: p.ref,
    payee_vpa: v.payee_vpa, vpa_type: v.vpa_type, payee_mobile: v.payee_mobile, vpa_handle: v.vpa_handle,
    clean_narration, raw_narration: narr,
  };
}

function analyze(transactions, customerName = '') {
  const ctx = { selfTokens: selfTokens(customerName), vpaMap: null };
  let rows = transactions.map((t) => enrich(t, ctx));
  // pass 2: a business UPI ID seen with exactly one lender identifies that lender on rows whose name didn't match
  const seen = new Map();
  for (const r of rows) {
    if (r.lender && r.vpa_type === 'BUSINESS_HANDLE' && r.payee_vpa) {
      const k = r.payee_vpa.toLowerCase();
      (seen.get(k) || seen.set(k, new Set()).get(k)).add(r.lender);
    }
  }
  ctx.vpaMap = new Map();
  for (const [k, set] of seen) {
    if (set.size === 1) {
      ctx.vpaMap.set(k, LENDERS.find((l) => l.name === [...set][0]));
    }
  }
  rows = transactions.map((t) => enrich(t, ctx));

  // Fill empty/NONE VPA from a lender's known business handles (learned on other rows).
  const lenderVpas = new Map();
  for (const r of rows) {
    if (r.lender && r.vpa_type === 'BUSINESS_HANDLE' && r.payee_vpa) {
      const arr = lenderVpas.get(r.lender) || [];
      if (!arr.includes(r.payee_vpa)) arr.push(r.payee_vpa);
      lenderVpas.set(r.lender, arr);
    }
  }
  for (const r of rows) {
    if (!r.lender || (r.payee_vpa && r.vpa_type !== 'NONE')) continue;
    const known = lenderVpas.get(r.lender);
    if (!known || !known[0]) continue;
    r.payee_vpa = known[0];
    r.vpa_type = 'BUSINESS_HANDLE';
    r.payee_mobile = '';
    r.vpa_handle = known[0].includes('@') ? known[0].split('@').pop().toLowerCase() : '';
  }

  const byLender = {};
  for (const r of rows) {
    if (!r.lender) continue;
    const L = (byLender[r.lender] ||= {
      lender: r.lender, type: r.lender_type, disbursals: 0, disbursed: 0, repayments: 0, repaid: 0,
      fees: 0, first: r.date, last: r.date, disb_dates: [], vpas: new Set(),
    });
    if (r.vpa_type === 'BUSINESS_HANDLE' && r.payee_vpa) L.vpas.add(r.payee_vpa);
    if (r.date < L.first) L.first = r.date;
    if (r.date > L.last) L.last = r.date;
    if (r.event === 'DISBURSAL') { L.disbursals++; L.disbursed += r.amount; L.disb_dates.push(r.date); }
    else if (['REPAYMENT', 'CARD_BILL_PAYMENT'].includes(r.event)) { L.repayments++; L.repaid += Math.abs(r.amount); }
    else if (r.event === 'LENDER_FEE') L.fees += Math.abs(r.amount);
  }
  const lenders = Object.values(byLender).map((l) => ({
    ...l, vpas: [...l.vpas], net_position: Math.round((l.disbursed - l.repaid) * 100) / 100,
  })).sort((a, b) => b.disbursed - a.disbursed);

  const unresolved = {};
  for (const r of rows) {
    if (!r.unresolved_flag) continue;
    const k = (r.counterparty_raw || r.remark || '?').toUpperCase();
    const u = (unresolved[k] ||= { name: k, count: 0, credit: 0, debit: 0, sample: r.raw_narration });
    u.count++;
    if (r.amount > 0) u.credit += r.amount; else u.debit += -r.amount;
  }

  const lastDate = rows.reduce((m, r) => (r.date > m ? r.date : m), '0000-00-00');
  const daysBefore = (d) => Math.round((new Date(lastDate) - new Date(d)) / 86400000);
  const stack = (days) => new Set(rows.filter((r) => r.event === 'DISBURSAL' && daysBefore(r.date) <= days).map((r) => r.lender)).size;

  const sum = (f) => rows.filter(f).reduce((s, r) => s + Math.abs(r.amount), 0);
  const summary = {
    as_of: lastDate,
    txn_count: rows.length,
    lenders_detected: lenders.length,
    total_disbursed: sum((r) => r.event === 'DISBURSAL'),
    disbursal_count: rows.filter((r) => r.event === 'DISBURSAL').length,
    total_repaid: sum((r) => ['REPAYMENT', 'CARD_BILL_PAYMENT'].includes(r.event)),
    repayment_count: rows.filter((r) => ['REPAYMENT', 'CARD_BILL_PAYMENT'].includes(r.event)).length,
    distinct_lenders_disbursing_30d: stack(30),
    distinct_lenders_disbursing_90d: stack(90),
    ecs_return_charges: rows.filter((r) => r.event === 'ECS_RETURN_CHARGE').length,
    unresolved_enach_debits: rows.filter((r) => r.event === 'ENACH_DEBIT_UNRESOLVED').length,
  };
  const mand = {};
  for (const r of rows.filter((x) => x.event === 'ENACH_DEBIT_UNRESOLVED')) {
    const m = (mand[r.ref] ||= { mandate: r.ref, via: r.counterparty_raw, hint: r.remark, count: 0, total: 0, amounts: new Set(), dates: [] });
    m.count++; m.total += Math.abs(r.amount); m.amounts.add(Math.abs(r.amount)); m.dates.push(r.date);
  }
  const mandates = Object.values(mand).map((m) => ({ ...m, amounts: [...m.amounts], recurring_same_amount: m.amounts.size === 1 && m.count >= 3 }));
  return { rows, lenders, mandates, unresolved: Object.values(unresolved).sort((a, b) => b.count - a.count), summary };
}

module.exports = { analyze, enrich };
