'use strict';
/**
 * narration.js — turns a raw bank narration into structured fields.
 * Written against ICICI-style AA narrations (truncated names, "/" separated),
 * but each parser is isolated so other banks can be added.
 */

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
const isNum = (s) => /^\d{6,}$/.test((s || '').trim());

const GENERIC_REMARKS = new Set([
  'NO REMARK', 'NO REMARKS', 'UPI', 'NA', 'PAYMENT FR', 'PAYMENT FO', 'PAID VIA M',
  'IN APP', 'UPIINTENT', 'UPI INTENT', 'UPIW2B', 'UPI PAYMEN', 'PAY VIA RA', 'PAY',
  'PAYMENT', 'PAYMENT TO', 'COLLECT TR', 'PAID VIA E', 'IMPS', 'IMPS TRANSACTIO',
  'FUND TRANSFER', 'TRANSFER TO FAM', 'API TXN', 'PAYOUT',
]);

function parseUPI(n) {
  const p = n.split('/');
  return {
    channel: 'UPI',
    counterparty_raw: clean(p[1]),
    vpa: clean(p[2]),
    remark: clean(p[3]),
    cp_bank: clean(p[4]),
    ref: clean(p[5]),
  };
}

function parseMMT(n) {
  const p = n.split('/');
  const rrn = p[2] || '';
  const rest = p.slice(3).map(clean);
  let remark = '', name = '', bank = '';
  if (rest.length >= 3) { remark = rest[0]; name = rest[1]; bank = rest[2]; }
  else if (rest.length === 2) {
    if (/^[A-Z]{4}0[A-Z0-9]{3,}$/i.test(rest[1])) { name = rest[0]; bank = rest[1]; }
    else { remark = rest[0]; name = rest[1]; }
  }
  else if (rest.length === 1) { name = rest[0]; }
  const toIdx = name.search(/\s+to\s+/i);
  if (toIdx > 0) name = name.slice(0, toIdx);
  if (!name && remark) { name = remark; remark = ''; }
  return { channel: 'IMPS', counterparty_raw: clean(name), remark, cp_bank: bank, ref: rrn, vpa: '' };
}

function parseINF(n) {
  const p = n.split('/');
  const remark = clean(p[3]);
  return {
    channel: 'IMPS/INFT (ICICI)',
    counterparty_raw: clean(p[4]),
    remark: isNum(remark) ? '' : remark,
    cp_bank: 'ICICI Bank',
    ref: clean(p[2]),
    vpa: '',
  };
}

function parseNEFT(n) {
  const m = n.match(/^NEFT-([A-Z0-9]+)-(.+)$/i);
  if (!m) return { channel: 'NEFT', counterparty_raw: '', remark: '', cp_bank: '', ref: '', vpa: '' };
  const utr = m[1];
  const tail = m[2];
  const idx = tail.indexOf('-');
  const name = idx > 0 ? tail.slice(0, idx) : tail;
  const remark = idx > 0 ? tail.slice(idx + 1) : '';
  return { channel: 'NEFT', counterparty_raw: clean(name), remark: clean(remark), cp_bank: utr.slice(0, 4), ref: utr, vpa: '' };
}

function parseACH(n) {
  const p = n.split('/');
  return { channel: 'eNACH/ACH', counterparty_raw: clean(p[1]), remark: clean(p[3]), cp_bank: '', ref: clean(p[2]), vpa: '' };
}

function parseBIL(n) {
  const p = n.split('/');
  let name = clean(p[3]);
  if (isNum(name) || !name) name = '';
  return { channel: 'Netbanking bill pay', counterparty_raw: name, remark: clean(p[4]), cp_bank: '', ref: clean(p[2]), vpa: '' };
}

function parseCMS(n) {
  const p = n.split('/');
  let name = clean(p[p.length - 1]);
  const dbl = name.split('__');
  if (dbl.length > 1) name = dbl[dbl.length - 1];
  if (/^SMSOTP/i.test(name) || isNum(name)) name = '';
  return { channel: 'CMS collection', counterparty_raw: clean(name), remark: '', cp_bank: '', ref: clean(p[1]), vpa: '' };
}

function parseCard(n, mode) {
  const p = n.split('/');
  return { channel: `Card (${mode})`, counterparty_raw: clean(p[1]), remark: '', cp_bank: '', ref: clean(p[3]), vpa: '' };
}

function parseOther(n) {
  if (/^ECSRTN/i.test(n)) return { channel: 'ECS return', counterparty_raw: '', remark: 'ECS/NACH RETURN CHARGE', cp_bank: '', ref: n, vpa: '' };
  if (/^AD~/i.test(n)) {
    const p = n.split('~');
    return { channel: 'Auto-debit (AD~)', counterparty_raw: clean((p[1] || '').replace(/^\d+/, '')), remark: '', cp_bank: '', ref: p[3] || '', vpa: '' };
  }
  if (/^CAM\//i.test(n)) return { channel: 'Cash deposit', counterparty_raw: '', remark: 'CASH DEPOSIT', cp_bank: '', ref: '', vpa: '' };
  if (/^NFS\//i.test(n)) return { channel: 'ATM', counterparty_raw: '', remark: 'CASH WITHDRAWAL', cp_bank: '', ref: '', vpa: '' };
  return { channel: 'OTHER', counterparty_raw: '', remark: clean(n), cp_bank: '', ref: '', vpa: '' };
}

function parseNarration(narration) {
  const n = clean(narration);
  const head = (n.match(/^([A-Z~]+)/i) || ['', ''])[1].toUpperCase();
  let r;
  if (n.startsWith('UPI/')) r = parseUPI(n);
  else if (n.startsWith('MMT/')) r = parseMMT(n);
  else if (n.startsWith('INF/')) r = parseINF(n);
  else if (/^NEFT-/i.test(n)) r = parseNEFT(n);
  else if (n.startsWith('ACH/')) r = parseACH(n);
  else if (n.startsWith('BIL/')) r = parseBIL(n);
  else if (n.startsWith('CMS/')) r = parseCMS(n);
  else if (['MIN', 'MPS', 'MSI', 'LIN'].includes(head)) r = parseCard(n, head);
  else r = parseOther(n);
  r.remark_is_generic = GENERIC_REMARKS.has((r.remark || '').toUpperCase());
  return r;
}

module.exports = { parseNarration, clean };
