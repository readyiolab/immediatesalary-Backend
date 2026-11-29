/**
 * Loan Book MIS service: fetch (bulk SQL) -> compute (single engine) -> filter -> shape.
 * The list, detail, summary, DPD, monthly and export endpoints all go through
 * getLoanBookRows, so they can never disagree with each other.
 */
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const loanBookQuery = require('./loanBookQuery');
const { getPortfolio } = require('./loanPortfolioService');
const { summarize, dpdSummary, monthly } = require('./loanBookCalculation');
const { TIMING_VS_DUE } = require('../config/loanBookConstants');

const MAX_BULK_LENDER_UPDATES = 1000;

function notFound(message) {
  const err = new Error(message);
  err.statusCode = 404;
  return err;
}

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function sameText(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

/** Filters that depend on calculated fields are applied after computation. */
function matchesComputedFilters(row, filters) {
  if (filters.status && !sameText(row.status, filters.status)) return false;
  if (filters.closureType && !sameText(row.closureType, filters.closureType)) return false;
  if (filters.dpdBucket && !sameText(row.dpdBucket, filters.dpdBucket)) return false;
  if (filters.loanType && !sameText(row.loanType, filters.loanType)) return false;
  if (filters.loanCycle != null && filters.loanCycle !== '' && Number(row.loanCycle) !== Number(filters.loanCycle)) return false;
  if (filters.dueMonth && row.dueMonth !== filters.dueMonth) return false;
  if (filters.leadSource && !sameText(row.leadSource, filters.leadSource)) return false;
  return true;
}

function sortRows(rows) {
  return rows.sort((a, b) => {
    const da = a.disbursalDate || '';
    const dbb = b.disbursalDate || '';
    if (da !== dbb) return da < dbb ? -1 : 1;
    return Number(a.loanId) - Number(b.loanId);
  });
}

function requireAsOn(asOnDate) {
  if (!asOnDate) throw badRequest('asOnDate is required');
  return asOnDate;
}

/** Sort, apply calculated filters and number the rows. */
function shapeLoanRows(loans, filters = {}) {
  const rows = sortRows(loans.filter((row) => matchesComputedFilters(row, filters)));
  rows.forEach((row, idx) => {
    row.sNo = idx + 1;
  });
  return rows;
}

/**
 * Receipts grouped the way the Loan Book monthly report expects them.
 * On-due receipts count as collected on or before the due date.
 */
function receiptsByMonthFromPayments(payments) {
  const grouped = new Map();
  for (const payment of payments) {
    if (!payment.paymentMonth) continue;
    const key = `${payment.loanId}|${payment.paymentMonth}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        loanId: payment.loanId,
        month: payment.paymentMonth,
        totalCollection: 0,
        collectionOnOrBeforeDue: 0,
        collectionAfterDue: 0,
      });
    }
    const row = grouped.get(key);
    const amount = Number(payment.amountReceived) || 0;
    row.totalCollection = Math.round((row.totalCollection + amount) * 100) / 100;
    if (payment.timingVsDue === TIMING_VS_DUE.AFTER) {
      row.collectionAfterDue = Math.round((row.collectionAfterDue + amount) * 100) / 100;
    } else if (payment.timingVsDue) {
      row.collectionOnOrBeforeDue = Math.round((row.collectionOnOrBeforeDue + amount) * 100) / 100;
    }
  }
  return Array.from(grouped.values());
}

/**
 * Every Loan Book row matching the filters, computed as on asOnDate,
 * sorted by disbursal date with sNo assigned.
 */
async function getLoanBookRows(asOnDate, filters = {}) {
  requireAsOn(asOnDate);
  const { loans } = await getPortfolio(asOnDate, filters);
  return shapeLoanRows(loans, filters);
}

async function getLoanBook(asOnDate, filters = {}, { page = 1, limit = 50 } = {}) {
  const rows = await getLoanBookRows(asOnDate, filters);
  const safeLimit = Math.max(1, Number(limit) || 50);
  const safePage = Math.max(1, Number(page) || 1);
  const start = (safePage - 1) * safeLimit;
  return {
    rows: rows.slice(start, start + safeLimit),
    meta: {
      asOnDate,
      total: rows.length,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(rows.length / safeLimit),
    },
  };
}

async function getSummary(asOnDate, filters = {}) {
  const rows = await getLoanBookRows(asOnDate, filters);
  return { asOnDate, ...summarize(rows) };
}

async function getDpdSummary(asOnDate, filters = {}) {
  const rows = await getLoanBookRows(asOnDate, filters);
  return dpdSummary(rows);
}

/**
 * Monthly MIS. `period` narrows the returned months: year, month (1-12),
 * fromMonth / toMonth (YYYY-MM).
 */
async function getMonthly(asOnDate, filters = {}, period = {}) {
  requireAsOn(asOnDate);
  const portfolio = await getPortfolio(asOnDate, filters);
  const rows = shapeLoanRows(portfolio.loans, filters);
  const months = monthly(rows, receiptsByMonthFromPayments(portfolio.payments));
  return months.filter((m) => {
    const [y, mm] = m.month.split('-').map(Number);
    if (period.year && y !== Number(period.year)) return false;
    if (period.month && mm !== Number(period.month)) return false;
    if (period.fromMonth && m.month < period.fromMonth) return false;
    if (period.toMonth && m.month > period.toMonth) return false;
    return true;
  });
}

async function getLoanBookDetail(loanRef, asOnDate) {
  requireAsOn(asOnDate);
  const loanId = await loanBookQuery.findLoanIdByRef(loanRef);
  if (!loanId) throw notFound('Loan not found');

  const portfolio = await getPortfolio(asOnDate, { loanId });
  const row = shapeLoanRows(portfolio.loans, {})[0];
  if (!row) throw notFound('Loan is not in the Loan Book as on this date (not disbursed)');

  const payments = [...portfolio.payments, ...portfolio.excludedPayments]
    .filter((p) => Number(p.loanId) === Number(loanId))
    .sort((a, b) => String(a.paymentDate || '').localeCompare(String(b.paymentDate || '')) || Number(a.ledgerId) - Number(b.ledgerId))
    .map((p) => ({
      ledgerId: p.ledgerId,
      transactionId: p.transactionId,
      entryType: p.entryType,
      sourceType: p.sourceType,
      sourceId: p.sourceId,
      paymentDate: p.paymentDate,
      amount: Number(p.amountReceived) || 0,
      paymentMode: p.paymentMode,
      referenceNumber: p.utrRefNo,
      mapped: !p.unmapped,
      countedAsOn: p.isValid && Number(p.amountReceived) > 0,
      paymentType: p.paymentType,
      timingVsDue: p.timingVsDue,
      daysVsDue: p.daysVsDue,
      remarks: p.remarks,
      dataCheck: p.dataCheck,
    }));

  return {
    asOnDate,
    loan: {
      loanId: row.loanId,
      loanAccount: row.loanAccount,
      leadId: row.leadId,
      loanType: row.loanType,
      loanCycle: row.loanCycle,
      leadSource: row.leadSource,
      loanSanctioned: row.loanSanctioned,
      sanctionDate: row.sanctionDate,
      loginDate: row.loginDate,
      disbursalDate: row.disbursalDate,
      netDisbAmount: row.netDisbAmount,
      pfDeduction: row.pfDeduction,
      gstAmount: row.gstAmount,
      roiPerDay: row.roiPerDay,
      pfPercentage: row.pfPercentage,
      repaymentAmountDue: row.repaymentAmountDue,
      tenureDays: row.tenureDays,
      repaymentDueDate: row.repaymentDueDate,
      aarshLoanNumber: row.aarshLoanNumber,
      systemStatus: row.systemStatus,
    },
    customer: {
      userId: row.userId,
      cmId: row.cmId,
      cmName: row.cmName,
      gender: row.gender,
      panNo: row.panNo,
      city: row.city,
      state: row.state,
      employerName: row.employerName,
      monthlyIncome: row.monthlyIncome,
      cibilScore: row.cibilScore,
    },
    paymentSummary: {
      paymentCount: payments.filter((p) => p.countedAsOn).length,
      totalReceived: row.totalReceived,
      lastPaymentDate: row.lastPaymentDate,
      receivedOnOrBeforeDue: row.receivedOnOrBeforeDue,
      receivedAfterDue: row.receivedAfterDue,
    },
    payments,
    loanBook: row,
    validation: { dataCheck: row.dataCheck, errors: row.dataCheckErrors },
  };
}

async function setLenderLoanNumber(loanRef, lenderLoanNumber, adminId = null) {
  const loanId = await loanBookQuery.findLoanIdByRef(loanRef);
  if (!loanId) throw notFound('Loan not found');
  const value = lenderLoanNumber == null || String(lenderLoanNumber).trim() === ''
    ? null
    : String(lenderLoanNumber).trim();

  const before = await db.query(
    `SELECT lender_loan_number FROM ${TABLES.LOAN_APPLICATIONS} WHERE id = ?`,
    [loanId]
  );
  await db.update(TABLES.LOAN_APPLICATIONS, { lender_loan_number: value }, 'id = ?', [loanId]);
  await logLenderChange(adminId, loanId, before?.lender_loan_number ?? null, value);
  return { loanId, lenderLoanNumber: value };
}

async function setLenderLoanNumbersBulk(items, adminId = null) {
  if (!Array.isArray(items) || items.length === 0) throw badRequest('items must be a non-empty array');
  if (items.length > MAX_BULK_LENDER_UPDATES) {
    throw badRequest(`At most ${MAX_BULK_LENDER_UPDATES} items per request`);
  }

  const lans = [...new Set(items.map((i) => String(i.loanAccountNumber || '').trim()).filter(Boolean))];
  const found = lans.length
    ? await db.queryAll(
      `SELECT id, loan_account_number FROM ${TABLES.LOAN_APPLICATIONS} WHERE loan_account_number IN (?)`,
      [lans]
    )
    : [];
  const idByLan = new Map(found.map((r) => [r.loan_account_number, r.id]));

  const updated = [];
  const notFoundLans = [];
  const connection = await db.beginTransaction();
  try {
    for (const item of items) {
      const lan = String(item.loanAccountNumber || '').trim();
      const loanId = idByLan.get(lan);
      if (!loanId) {
        notFoundLans.push(lan || null);
        continue;
      }
      const value = item.lenderLoanNumber == null || String(item.lenderLoanNumber).trim() === ''
        ? null
        : String(item.lenderLoanNumber).trim();
      await connection.execute(
        `UPDATE ${TABLES.LOAN_APPLICATIONS} SET lender_loan_number = ? WHERE id = ?`,
        [value, loanId]
      );
      updated.push({ loanId, loanAccountNumber: lan, lenderLoanNumber: value });
    }
    await db.commit(connection);
  } catch (err) {
    await db.rollback(connection);
    throw err;
  }

  await logLenderChange(adminId, null, null, { bulk: true, updated: updated.length });
  return { updatedCount: updated.length, updated, notFound: notFoundLans };
}

async function logLenderChange(adminId, loanId, oldValue, newValue) {
  if (!adminId) return;
  try {
    await db.insert(TABLES.ADMIN_ACTIVITY_LOGS, {
      admin_id: adminId,
      action_type: 'UPDATE_LENDER_LOAN_NUMBER',
      target_table: TABLES.LOAN_APPLICATIONS,
      target_id: loanId,
      target_user_id: null,
      old_data: JSON.stringify({ lender_loan_number: oldValue }),
      new_data: JSON.stringify(typeof newValue === 'object' && newValue !== null ? newValue : { lender_loan_number: newValue }),
    });
  } catch (err) {
    console.error('[LoanBook] lender loan number audit failed:', err.message);
  }
}

module.exports = {
  shapeLoanRows,
  getLoanBookRows,
  getLoanBook,
  getSummary,
  getDpdSummary,
  getMonthly,
  getLoanBookDetail,
  setLenderLoanNumber,
  setLenderLoanNumbersBulk,
};
