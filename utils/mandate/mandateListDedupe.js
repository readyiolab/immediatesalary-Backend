/**
 * Dedupe Payment Gateway mandate rows to one card per loan.
 * Prefer registered > pending > failed/unknown; when loan_mandate_status is set,
 * prefer the row whose status matches it.
 */

const STATUS_RANK = {
  registered: 3,
  authorized: 3,
  active: 3,
  success: 3,
  completed: 3,
  pending: 2,
  initiated: 2,
  created: 2,
  processing: 2,
  in_process: 2,
  'in progress': 2,
  failed: 1,
  rejected: 1,
  expired: 1,
  revoked: 1,
  cancelled: 1,
  dropped: 1,
  unknown: 0,
};

function normalizeStatus(status) {
  return String(status || '').toLowerCase().trim();
}

function statusRank(status) {
  const key = normalizeStatus(status);
  return STATUS_RANK[key] ?? 0;
}

function loanKey(row) {
  if (row?.loan_application_id != null && row.loan_application_id !== '') {
    return `id:${row.loan_application_id}`;
  }
  const appNo = String(row?.application_no || '').trim();
  if (appNo) return `app:${appNo}`;
  return `txn:${row?.transaction_id || row?.id || Math.random()}`;
}

function preferRow(current, candidate) {
  if (!current) return candidate;

  const loanMandate = normalizeStatus(candidate.loan_mandate_status ?? current.loan_mandate_status);
  if (loanMandate) {
    const curMatch = normalizeStatus(current.status) === loanMandate;
    const candMatch = normalizeStatus(candidate.status) === loanMandate;
    if (candMatch && !curMatch) return candidate;
    if (curMatch && !candMatch) return current;
  }

  const curRank = statusRank(current.status);
  const candRank = statusRank(candidate.status);
  if (candRank !== curRank) return candRank > curRank ? candidate : current;

  // Tie-break: prefer row with a real UMRN, then newer created_at
  const curUmrn = current.umrn && String(current.umrn).toLowerCase() !== 'pending';
  const candUmrn = candidate.umrn && String(candidate.umrn).toLowerCase() !== 'pending';
  if (candUmrn && !curUmrn) return candidate;
  if (curUmrn && !candUmrn) return current;

  const curTs = Date.parse(current.created_at || 0) || 0;
  const candTs = Date.parse(candidate.created_at || 0) || 0;
  return candTs >= curTs ? candidate : current;
}

/**
 * @param {Array<object>} rows
 * @returns {Array<object>}
 */
function dedupeMandatesByLoan(rows = []) {
  const bestByLoan = new Map();
  for (const row of rows) {
    if (!row) continue;
    const key = loanKey(row);
    bestByLoan.set(key, preferRow(bestByLoan.get(key), row));
  }
  return [...bestByLoan.values()];
}

module.exports = {
  dedupeMandatesByLoan,
  statusRank,
  loanKey,
  preferRow,
};
