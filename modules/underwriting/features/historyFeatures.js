const { calendarDaysBetween } = require('../../../utils/date/indiaCalendar');

function diffDays(fromDate, toDate) {
  return calendarDaysBetween(fromDate, toDate);
}

function historyFeatures({ completedLoans = 0, repayments = [], asOf = new Date() }) {
  let maxDpd = 0;
  for (const row of repayments) {
    if (!row.due_date) continue;
    const endDate = row.status === 'paid'
      ? (row.paid_at || row.payment_date || asOf)
      : asOf;
    const days = diffDays(row.due_date, endDate);
    if (days != null && days > maxDpd) maxDpd = days;
  }
  const ordered = [...repayments].sort((a, b) => Number(b.id || 0) - Number(a.id || 0));
  return {
    completed_loans: Number(completedLoans) || 0,
    max_dpd_internal: maxDpd,
    last_repayment_status: ordered[0]?.status || null,
  };
}

module.exports = { historyFeatures, diffDays };
