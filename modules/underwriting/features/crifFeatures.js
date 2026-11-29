/**
 * Stable CRIF variables. Input is the mapped Digitap report (tradelines + inquiries),
 * never a rule reading raw bureau JSON.
 */

function parseDate(value) {
  if (!value) return null;
  const s = String(value).trim();
  const dmy = s.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
  if (dmy) {
    const d = new Date(`${dmy[3]}-${dmy[2]}-${dmy[1]}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(`${s.slice(0, 10)}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function monthsAgo(asOf, months) {
  const d = new Date(asOf.getTime());
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

function reportedWithin(tradeline, since) {
  const raw = tradeline.report_date || tradeline.open_date || null;
  const d = parseDate(raw);
  if (!d) return true;
  return d.getTime() >= since.getTime();
}

function countInquiries(history, days, asOf) {
  const cutoff = asOf.getTime() - days * 24 * 60 * 60 * 1000;
  return (history || []).filter((row) => {
    const d = parseDate(row.inquiry_date || row['INQUIRY-DT'] || row.INQUIRY_DATE || row.date);
    return d && d.getTime() >= cutoff;
  }).length;
}

function emiAmount(tradeline) {
  const raw = tradeline.obligation != null ? tradeline.obligation : tradeline.installment_amt;
  if (raw == null || raw === '') return null;
  const n = Number(String(raw).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function isShortTerm(tradeline) {
  if (tradeline.status !== 'active') return false;
  if (/card/i.test(String(tradeline.account_type || ''))) return false;
  if (tradeline.repayment_tenure != null && Number(tradeline.repayment_tenure) > 12) return false;
  if (tradeline.repayment_tenure != null && Number(tradeline.repayment_tenure) <= 12) return true;
  return !tradeline.secured && /personal|consumer|short|payday|micro|unsecured/i.test(
    String(tradeline.account_type || '')
  );
}

function emptyCrif() {
  return {
    bureau_score: null,
    is_ntc: null,
    dpd_30_12m: null,
    dpd_90_24m: null,
    write_off_flag: null,
    settled_flag: null,
    enquiries_7d: null,
    enquiries_30d: null,
    enquiries_90d: null,
    active_short_term_loans: null,
    total_obligation_emi: null,
    unsecured_exposure_total: null,
    bureau_available: 0,
    bureau_failed: 1,
    bureau_age_days: null,
  };
}

function crifFeatures({ available, failed, mapped, ageDays, asOf = new Date() }) {
  if (!available || !mapped) {
    return emptyCrif();
  }
  const tradelines = Array.isArray(mapped.tradelines) ? mapped.tradelines : [];
  const since12 = monthsAgo(asOf, 12);
  const since24 = monthsAgo(asOf, 24);
  const emis = tradelines
    .filter((t) => t.status === 'active')
    .map(emiAmount)
    .filter((n) => n != null);
  const unsecured = tradelines.filter((t) => t.status === 'active' && !t.secured);

  return {
    bureau_score: mapped.cibil_score == null ? null : Number(mapped.cibil_score),
    is_ntc: mapped.is_new_to_credit ? 1 : 0,
    dpd_30_12m: tradelines.filter((t) => Number(t.dpd) >= 30 && reportedWithin(t, since12)).length,
    dpd_90_24m: tradelines.filter((t) => Number(t.dpd) >= 90 && reportedWithin(t, since24)).length,
    write_off_flag: tradelines.some((t) => t.write_off) ? 1 : 0,
    settled_flag: tradelines.some((t) => t.settlement) ? 1 : 0,
    enquiries_7d: countInquiries(mapped.inquiry_history, 7, asOf),
    enquiries_30d: countInquiries(mapped.inquiry_history, 30, asOf),
    enquiries_90d: countInquiries(mapped.inquiry_history, 90, asOf),
    active_short_term_loans: tradelines.filter(isShortTerm).length,
    total_obligation_emi: emis.length ? emis.reduce((s, n) => s + n, 0) : 0,
    unsecured_exposure_total: unsecured.reduce((s, t) => s + (Number(t.current_balance) || 0), 0),
    bureau_available: failed ? 0 : 1,
    bureau_failed: failed ? 1 : 0,
    bureau_age_days: ageDays == null ? null : ageDays,
  };
}

module.exports = { crifFeatures, emptyCrif, parseDate, countInquiries };
