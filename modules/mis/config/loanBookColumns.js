/**
 * Loan Book MIS export layout: columns A:AQ in specification order.
 * `type` drives CSV/XLSX formatting only; values always come from the
 * calculation engine's row object.
 */
const { dataCheckText } = require('../services/loanBookCalculation');

const LOAN_BOOK_COLUMNS = Object.freeze([
  { col: 'A', header: 'S.No', key: 'sNo', type: 'number' },
  { col: 'B', header: 'CM ID', key: 'cmId', type: 'text' },
  { col: 'C', header: 'Loan A/C', key: 'loanAccount', type: 'text' },
  { col: 'D', header: 'Loan Type', key: 'loanType', type: 'text' },
  { col: 'E', header: 'Lead Source', key: 'leadSource', type: 'text' },
  { col: 'F', header: 'CM Name', key: 'cmName', type: 'text' },
  { col: 'G', header: 'Gender', key: 'gender', type: 'text' },
  { col: 'H', header: 'PAN No', key: 'panNo', type: 'text' },
  { col: 'I', header: 'Login Date', key: 'loginDate', type: 'date' },
  { col: 'J', header: 'City', key: 'city', type: 'text' },
  { col: 'K', header: 'State', key: 'state', type: 'text' },
  { col: 'L', header: 'Employer Name', key: 'employerName', type: 'text' },
  { col: 'M', header: 'CIBIL Score', key: 'cibilScore', type: 'number' },
  { col: 'N', header: 'Monthly Income', key: 'monthlyIncome', type: 'amount' },
  { col: 'O', header: 'Loan Sanctioned', key: 'loanSanctioned', type: 'amount' },
  { col: 'P', header: 'Sanction Date', key: 'sanctionDate', type: 'date' },
  { col: 'Q', header: 'Disbursal Date', key: 'disbursalDate', type: 'date' },
  { col: 'R', header: 'Net Disb Amount', key: 'netDisbAmount', type: 'amount' },
  { col: 'S', header: 'PF Deduction', key: 'pfDeduction', type: 'amount' },
  { col: 'T', header: 'GST Amt', key: 'gstAmount', type: 'amount' },
  { col: 'U', header: 'ROI (per day)', key: 'roiPerDay', type: 'percent' },
  { col: 'V', header: 'PF %', key: 'pfPercentage', type: 'percent' },
  { col: 'W', header: 'Repayment Amount (Due)', key: 'repaymentAmountDue', type: 'amount' },
  { col: 'X', header: 'Tenure (Days)', key: 'tenureDays', type: 'number' },
  { col: 'Y', header: 'Repayment Due Date', key: 'repaymentDueDate', type: 'date' },
  { col: 'Z', header: 'AARSH Loan Number', key: 'aarshLoanNumber', type: 'text' },
  { col: 'AA', header: 'Loan Cycle #', key: 'loanCycle', type: 'number' },
  { col: 'AB', header: 'Disb Month', key: 'disbMonth', type: 'month' },
  { col: 'AC', header: 'Due Month', key: 'dueMonth', type: 'month' },
  { col: 'AD', header: 'Total Received', key: 'totalReceived', type: 'amount' },
  { col: 'AE', header: 'Last Payment Date', key: 'lastPaymentDate', type: 'date' },
  { col: 'AF', header: 'Received On/Before Due', key: 'receivedOnOrBeforeDue', type: 'amount' },
  { col: 'AG', header: 'Received After Due', key: 'receivedAfterDue', type: 'amount' },
  { col: 'AH', header: 'Closed Flag', key: 'closedFlag', type: 'number' },
  { col: 'AI', header: 'Rebate / Waiver', key: 'rebateWaiver', type: 'amount' },
  { col: 'AJ', header: 'Outstanding', key: 'outstanding', type: 'amount' },
  { col: 'AK', header: 'Excess Received', key: 'excessReceived', type: 'amount' },
  { col: 'AL', header: 'Status', key: 'status', type: 'text' },
  { col: 'AM', header: 'Closure Type', key: 'closureType', type: 'text' },
  { col: 'AN', header: 'Matured / Resolved (1/0)', key: 'maturedResolved', type: 'number' },
  { col: 'AO', header: 'DPD (as-on)', key: 'dpd', type: 'number' },
  { col: 'AP', header: 'DPD Bucket', key: 'dpdBucket', type: 'text' },
  { col: 'AQ', header: 'Data Check', key: 'dataCheck', type: 'text', value: dataCheckText },
]);

function columnValue(column, row) {
  const value = column.value ? column.value(row) : row[column.key];
  return value === undefined ? null : value;
}

module.exports = { LOAN_BOOK_COLUMNS, columnValue };
