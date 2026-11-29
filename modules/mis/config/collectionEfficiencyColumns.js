/**
 * Collection Efficiency export columns. Values come from the matured report.
 */
const MEASURE_COLUMNS = Object.freeze([
  { header: 'Loans matured', key: 'maturedLoans', type: 'number' },
  { header: 'Amount due', key: 'amountDue', type: 'amount' },
  { header: 'Collected', key: 'collectedCapped', type: 'amount' },
  { header: 'CE %', key: 'cePercent', type: 'cePercent' },
  { header: 'Waiver', key: 'waiver', type: 'amount' },
  { header: 'CE % incl. waiver', key: 'ceInclWaiverPercent', type: 'cePercent' },
  { header: 'Collected on/before due', key: 'collectedOnOrBeforeDue', type: 'amount' },
  { header: 'On-time CE %', key: 'onTimeCePercent', type: 'cePercent' },
  { header: 'Unpaid loans', key: 'unpaidLoans', type: 'number' },
  { header: 'Unpaid amount', key: 'unpaidAmount', type: 'amount' },
]);

const DPD_COLUMNS = Object.freeze([
  { header: 'DPD bucket', key: 'label', type: 'text' },
  { header: 'Loans', key: 'loanCount', type: 'number' },
  { header: 'Unpaid amount', key: 'unpaidAmount', type: 'amount' },
  { header: '% of matured due', key: 'percentOfMaturedDue', type: 'cePercent' },
]);

function groupColumns(firstHeader) {
  return Object.freeze([{ header: firstHeader, key: 'label', type: 'text' }, ...MEASURE_COLUMNS]);
}

const CE_SECTIONS = Object.freeze([
  { title: '1. By due month', key: 'byDueMonth', columns: groupColumns('Due month') },
  { title: '2. By repayment due date', key: 'byDueDate', columns: groupColumns('Due date') },
  { title: '3. By loan type (fresh vs repeat)', key: 'byLoanType', columns: groupColumns('Loan type') },
  { title: '4. By disbursal month (vintage)', key: 'byDisbMonth', columns: groupColumns('Disb month') },
  { title: '5. By CIBIL band', key: 'byCibilBand', columns: groupColumns('CIBIL band') },
  { title: '6. By ticket size', key: 'byTicketSize', columns: groupColumns('Ticket band') },
  { title: '7. By state', key: 'byState', columns: groupColumns('State') },
  { title: '8. DPD bucket (recalculated as-on date)', key: 'dpd', columns: DPD_COLUMNS },
]);

module.exports = {
  MEASURE_COLUMNS,
  DPD_COLUMNS,
  CE_SECTIONS,
};
