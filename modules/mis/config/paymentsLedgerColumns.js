/**
 * Payments Ledger export columns, in specification order.
 */
const PAYMENTS_LEDGER_COLUMNS = Object.freeze([
  { header: 'Payment Date', key: 'paymentDate', type: 'date' },
  { header: 'Loan A/C', key: 'loanAccount', type: 'text' },
  { header: 'Amount Received', key: 'amountReceived', type: 'amount' },
  { header: 'UTR / Ref No', key: 'utrRefNo', type: 'text' },
  { header: 'Payment Type', key: 'paymentType', type: 'text' },
  { header: 'Remarks', key: 'remarks', type: 'text' },
  { header: 'Customer Name', key: 'customerName', type: 'text' },
  { header: 'Due Date', key: 'dueDate', type: 'date' },
  { header: 'Payment Month', key: 'paymentMonth', type: 'text' },
  { header: 'Timing vs Due', key: 'timingVsDue', type: 'text' },
  { header: 'Days vs Due', key: 'daysVsDue', type: 'number' },
]);

module.exports = { PAYMENTS_LEDGER_COLUMNS };
