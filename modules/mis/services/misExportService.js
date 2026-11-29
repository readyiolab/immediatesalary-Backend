/**
 * Payments Ledger, Collection Efficiency and the combined three-report workbook.
 * Every sheet is filled from the same services the JSON APIs use.
 */
const { getPaymentRows } = require('./paymentsLedgerService');
const { getCollectionEfficiency, buildReport } = require('./collectionEfficiencyService');
const { reconcilePortfolio } = require('./misReconciliationService');
const { exportLoanBook } = require('./loanBookExportService');
const { shapeLoanRows } = require('./loanBookService');
const { getPortfolio } = require('./loanPortfolioService');
const { LOAN_BOOK_COLUMNS } = require('../config/loanBookColumns');
const { PAYMENTS_LEDGER_COLUMNS } = require('../config/paymentsLedgerColumns');
const { CE_SECTIONS } = require('../config/collectionEfficiencyColumns');
const { KPI_COLUMNS, RECORD_COLUMNS } = require('../config/collectionDashboardColumns');
const { getCollectionDashboard } = require('./collectionDashboardService');
const {
  buildCsv,
  buildSectionCsv,
  buildSheet,
  writeWorkbook,
  CSV_TYPE,
  XLSX_TYPE,
} = require('./misSheetBuilder');

function fileResult(format, fileName, body, rowCount) {
  return {
    format,
    fileName,
    contentType: format === 'csv' ? CSV_TYPE : XLSX_TYPE,
    body,
    rowCount,
  };
}

function ceLead(asOnDate, filters = {}) {
  const active = Object.entries({
    'Due month': [filters.fromDueMonth, filters.toDueMonth].filter(Boolean).join(' to '),
    'Disbursal month': [filters.fromDisbMonth, filters.toDisbMonth].filter(Boolean).join(' to '),
    'Loan type': filters.loanType,
    'CIBIL band': filters.cibilBand,
    'Ticket band': filters.ticketBand,
    State: filters.state,
    'Loan A/C': filters.loanAccount,
    'CM ID': filters.cmId,
  }).filter(([, value]) => value);
  const lines = [
    ['Collection efficiency - matured loans only'],
    ['As-on date', asOnDate],
    ['Matured = due date <= as-on date. Collected is cash received, including any fine, and can exceed the amount due.'],
  ];
  if (active.length) lines.push(['Filters', active.map(([name, value]) => `${name}: ${value}`).join('; ')]);
  return lines;
}

function settingsSheet(asOnDate) {
  return [
    ['Settings'],
    ['As-on date', asOnDate],
    ['Matured = due date <= as-on date. Collected is cash received, including any fine, and can exceed the amount due.'],
    ['Change the as-on date on the Loan Book MIS page and download the workbook again.'],
  ];
}

function ceSections(report) {
  return CE_SECTIONS.map((section) => {
    const block = report[section.key] || { rows: [] };
    const rows = section.key === 'dpd'
      ? block.rows
      : [...(block.rows || []), block.total].filter(Boolean);
    return {
      title: section.title,
      columns: section.columns,
      rows,
      footer: section.key === 'dpd' ? block.note : undefined,
    };
  });
}

async function exportPaymentsLedger(asOnDate, filters = {}, format = 'xlsx') {
  const rows = await getPaymentRows(asOnDate, filters);
  const fileBase = `Payments_Ledger_MIS_${asOnDate}`;
  if (format === 'csv') return fileResult('csv', `${fileBase}.csv`, buildCsv(PAYMENTS_LEDGER_COLUMNS, rows), rows.length);
  const body = writeWorkbook([
    { name: 'Payments Ledger', sheet: buildSheet(PAYMENTS_LEDGER_COLUMNS, rows) },
    { name: 'Report Info', aoa: [['Payments Ledger MIS'], ['As-On Date', asOnDate], ['Receipts', rows.length]] },
  ]);
  return fileResult('xlsx', `${fileBase}.xlsx`, body, rows.length);
}

const STATUS_LABEL = {
  upcoming: 'Upcoming',
  due_today: 'Due today',
  paid: 'Paid',
  partially_paid: 'Partially paid',
  overdue: 'Overdue',
  defaulted: 'Defaulted',
};
const TONE_LABEL = {
  on_track: 'On track',
  at_risk: 'At risk',
  overdue: 'Overdue',
  critical: 'Critical',
};

function dashboardRows(report) {
  const kpis = (report.kpis || []).map((row) => ({
    ...row,
    value: row.value == null ? 'N/A' : row.value,
    previousValue: row.previousValue == null ? '' : row.previousValue,
    delta: row.delta == null ? '' : row.delta,
  }));
  const records = (report.records || []).map((row) => ({
    ...row,
    status: STATUS_LABEL[row.status] || row.status,
    tone: TONE_LABEL[row.tone] || row.tone,
  }));
  return { kpis, records };
}

function dashboardLead(report) {
  const rules = report.rules || {};
  return [
    ['Collection dashboard'],
    ['As-on date', rules.asOnDate],
    ['Period', [rules.periodFrom, rules.periodTo].filter(Boolean).join(' to ')],
    ['Timezone', rules.timezone],
    ['Grace period days', rules.gracePeriodDays],
    [rules.cohort || ''],
  ];
}

async function exportCollectionDashboard(asOnDate, filters = {}) {
  const report = await getCollectionDashboard(asOnDate, { ...filters, exportAll: true, page: 1 });
  const { records } = dashboardRows(report);
  const fileBase = `Collection_Dashboard_${asOnDate}`;
  return fileResult('csv', `${fileBase}.csv`, buildCsv(RECORD_COLUMNS, records), records.length);
}

function dashboardSheet(report) {
  const { kpis, records } = dashboardRows(report);
  return {
    name: 'Collection Dashboard',
    stacked: [
      { title: 'KPIs', columns: KPI_COLUMNS, rows: kpis },
      { title: 'Installments', columns: RECORD_COLUMNS, rows: records },
    ],
    lead: dashboardLead(report),
  };
}

async function exportCollectionEfficiency(asOnDate, filters = {}, format = 'xlsx') {
  const report = await getCollectionEfficiency(asOnDate, filters);
  const sections = ceSections(report);
  const rowCount = sections.reduce((acc, section) => acc + section.rows.length, 0);
  const fileBase = `Collection_Efficiency_MIS_${asOnDate}`;
  if (format === 'csv') return fileResult('csv', `${fileBase}.csv`, buildSectionCsv(sections), rowCount);
  const body = writeWorkbook([
    { name: 'Collection Efficiency', stacked: sections, lead: ceLead(asOnDate, filters) },
    { name: 'Settings', aoa: settingsSheet(asOnDate) },
    { name: 'Report Info', aoa: [['Collection Efficiency MIS'], ['As-On Date', asOnDate]] },
  ]);
  return fileResult('xlsx', `${fileBase}.xlsx`, body, rowCount);
}

/**
 * One workbook: Loan Book, Payments Ledger, Collection Efficiency, Reconciliation, Report Info.
 * Scoped by as-on date only, so the three reports describe the same portfolio.
 */
async function exportCombined(asOnDate, ceFilters = {}) {
  const portfolio = await getPortfolio(asOnDate, {});
  const loans = shapeLoanRows(portfolio.loans, {});
  const payments = [...portfolio.payments].sort((a, b) =>
    String(a.paymentDate || '').localeCompare(String(b.paymentDate || '')) || Number(a.ledgerId) - Number(b.ledgerId));
  const efficiency = buildReport(portfolio.loans, asOnDate, ceFilters);
  const dashboard = await getCollectionDashboard(asOnDate, {
    preset: 'this_month',
    loanType: ceFilters.loanType,
    state: ceFilters.state,
    search: ceFilters.loanAccount || ceFilters.cmId || undefined,
    exportAll: true,
  });
  const reconciliation = reconcilePortfolio(portfolio, asOnDate);
  const sections = ceSections(efficiency);
  const reconRows = [
    ['As-On Date', asOnDate],
    ['Loan Book total received', reconciliation.loanBookTotalReceived],
    ['Payments Ledger total received', reconciliation.paymentsLedgerTotalReceived],
    ['Difference', reconciliation.difference],
    ['Status', reconciliation.status],
    [],
    ['Loan A/C', 'Loan Book', 'Payments Ledger', 'Difference'],
    ...reconciliation.loans.map((loan) => [loan.loanAccount, loan.loanBookReceived, loan.paymentsLedgerReceived, loan.difference]),
  ];
  const body = writeWorkbook([
    { name: 'Loan Book', sheet: buildSheet(LOAN_BOOK_COLUMNS, loans) },
    { name: 'Payments Ledger', sheet: buildSheet(PAYMENTS_LEDGER_COLUMNS, payments) },
    { name: 'Collection Efficiency', stacked: sections, lead: ceLead(asOnDate, ceFilters) },
    dashboardSheet(dashboard),
    { name: 'Reconciliation', aoa: reconRows },
    {
      name: 'Report Info',
      aoa: [
        ['Loan Book MIS'],
        ['As-On Date', asOnDate],
        ['Loans', loans.length],
        ['Receipts', payments.length],
        ['Reconciliation', reconciliation.status],
      ],
    },
    { name: 'Settings', aoa: settingsSheet(asOnDate) },
  ]);
  return fileResult('xlsx', `Loan_Book_MIS_${asOnDate}.xlsx`, body, loans.length);
}

module.exports = {
  exportPaymentsLedger,
  exportCollectionEfficiency,
  exportCollectionDashboard,
  exportCombined,
  exportLoanBook,
};
