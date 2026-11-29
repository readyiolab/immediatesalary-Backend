/**
 * Loan Book MIS export (CSV / XLSX). Uses the exact rows produced by
 * loanBookService.getLoanBookRows — no calculation happens here.
 */
const loanBookService = require('./loanBookService');
const { LOAN_BOOK_COLUMNS } = require('../config/loanBookColumns');
const { buildCsv, buildSheet, writeWorkbook, toExcelSerial, CSV_TYPE, XLSX_TYPE } = require('./misSheetBuilder');

function buildXlsx(rows, asOnDate) {
  return writeWorkbook([
    { name: 'Loan Book', sheet: buildSheet(LOAN_BOOK_COLUMNS, rows) },
    { name: 'Report Info', aoa: [['Loan Book MIS'], ['As-On Date', asOnDate], ['Loans', rows.length]] },
  ]);
}

/**
 * @returns {{ format, fileName, contentType, body, rowCount }}
 */
async function exportLoanBook(asOnDate, filters = {}, format = 'xlsx') {
  const rows = await loanBookService.getLoanBookRows(asOnDate, filters);
  const fileBase = `Loan_Book_MIS_${asOnDate}`;

  if (format === 'csv') {
    return {
      format: 'csv',
      fileName: `${fileBase}.csv`,
      contentType: CSV_TYPE,
      body: buildCsv(LOAN_BOOK_COLUMNS, rows),
      rowCount: rows.length,
    };
  }

  return {
    format: 'xlsx',
    fileName: `${fileBase}.xlsx`,
    contentType: XLSX_TYPE,
    body: buildXlsx(rows, asOnDate),
    rowCount: rows.length,
  };
}

module.exports = { exportLoanBook, buildCsv: (rows) => buildCsv(LOAN_BOOK_COLUMNS, rows), buildXlsx, toExcelSerial };
