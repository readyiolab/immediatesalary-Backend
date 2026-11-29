/**
 * Collection dashboard export columns. Values come from the dashboard calculator.
 */
const KPI_COLUMNS = Object.freeze([
  { header: 'KPI', key: 'label', type: 'text' },
  { header: 'Value', key: 'value', type: 'text' },
  { header: 'Previous', key: 'previousValue', type: 'text' },
  { header: 'Change', key: 'delta', type: 'text' },
  { header: 'Formula', key: 'formula', type: 'text' },
]);

const RECORD_COLUMNS = Object.freeze([
  { header: 'Customer', key: 'customerName', type: 'text' },
  { header: 'Customer code', key: 'customerCode', type: 'text' },
  { header: 'Loan A/C', key: 'loanAccount', type: 'text' },
  { header: 'Agent', key: 'agentName', type: 'text' },
  { header: 'State', key: 'state', type: 'text' },
  { header: 'Loan type', key: 'loanType', type: 'text' },
  { header: 'Due date', key: 'dueDate', type: 'date' },
  { header: 'EMI amount', key: 'emiAmount', type: 'amount' },
  { header: 'Collected', key: 'allocated', type: 'amount' },
  { header: 'Outstanding', key: 'outstanding', type: 'amount' },
  { header: 'Overdue amount', key: 'overdueAmount', type: 'amount' },
  { header: 'Status', key: 'status', type: 'text' },
  { header: 'Indicator', key: 'tone', type: 'text' },
  { header: 'DPD', key: 'dpd', type: 'number' },
  { header: 'Next due date', key: 'nextDueDate', type: 'date' },
  { header: 'Payment mode', key: 'paymentMode', type: 'text' },
]);

module.exports = { KPI_COLUMNS, RECORD_COLUMNS };
