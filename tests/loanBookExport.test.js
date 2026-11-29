jest.mock('../modules/mis/services/loanBookService', () => ({ getLoanBookRows: jest.fn() }));

const XLSX = require('xlsx');
const loanBookService = require('../modules/mis/services/loanBookService');
const { exportLoanBook, toExcelSerial } = require('../modules/mis/services/loanBookExportService');
const { LOAN_BOOK_COLUMNS } = require('../modules/mis/config/loanBookColumns');
const { PAYMENTS_LEDGER_COLUMNS } = require('../modules/mis/config/paymentsLedgerColumns');
const { computeLoanBookRow } = require('../modules/mis/services/loanBookCalculation');

const EXPECTED_HEADERS = [
  'S.No', 'CM ID', 'Loan A/C', 'Loan Type', 'Lead Source', 'CM Name', 'Gender', 'PAN No', 'Login Date', 'City',
  'State', 'Employer Name', 'CIBIL Score', 'Monthly Income', 'Loan Sanctioned', 'Sanction Date', 'Disbursal Date',
  'Net Disb Amount', 'PF Deduction', 'GST Amt', 'ROI (per day)', 'PF %', 'Repayment Amount (Due)', 'Tenure (Days)',
  'Repayment Due Date', 'AARSH Loan Number', 'Loan Cycle #', 'Disb Month', 'Due Month', 'Total Received',
  'Last Payment Date', 'Received On/Before Due', 'Received After Due', 'Closed Flag', 'Rebate / Waiver',
  'Outstanding', 'Excess Received', 'Status', 'Closure Type', 'Matured / Resolved (1/0)', 'DPD (as-on)',
  'DPD Bucket', 'Data Check',
];

function columnLetter(index) {
  return XLSX.utils.encode_col(index);
}

const AS_ON = '2026-09-30';
const rows = [
  computeLoanBookRow({
    loanId: 1, userId: 1, cmId: 'CM1', loanAccount: 'LAN1', leadSource: 'Direct', cmName: 'Asha, "A"',
    gender: 'female', panNo: 'ABCDE1234F', loginDate: '2026-08-01', city: 'Pune', state: 'MH', employerName: 'Acme',
    cibilScore: 700, monthlyIncome: 40000, loanSanctioned: 30000, sanctionDate: '2026-08-05', disbursalDate: '2026-08-07',
    netDisbAmount: 27000, pfDeduction: 2542.37, gstAmount: 457.63, roiPercentPerDay: 1, pfPercent: 10,
    repaymentAmountDue: 36600, tenureDays: 30, repaymentDueDate: '2026-09-06', aarshLoanNumber: 'AARSH-9',
    storedLoanCycle: 1, systemStatus: 'closed', closedAt: '2026-09-04', totalReceived: 36000,
    lastPaymentDate: '2026-09-04', receivedOnOrBeforeDue: 36000, receivedAfterDue: 0, hasPrepayment: 1, lanCount: 1,
  }, AS_ON),
  computeLoanBookRow({
    loanId: 2, userId: 2, cmId: null, loanAccount: 'LAN2', cmName: 'Bina', panNo: 'BAD', loanSanctioned: 10000,
    disbursalDate: '2026-08-10', repaymentAmountDue: 12000, tenureDays: 30, repaymentDueDate: '2026-09-09',
    roiPercentPerDay: 1, storedLoanCycle: 2, systemStatus: 'disbursed', totalReceived: 0, lanCount: 1,
  }, AS_ON),
];
rows.forEach((r, i) => { r.sNo = i + 1; });

beforeEach(() => {
  loanBookService.getLoanBookRows.mockResolvedValue(rows);
});

describe('Loan Book export layout', () => {
  test('43 columns A:AQ in exact specification order', () => {
    expect(LOAN_BOOK_COLUMNS).toHaveLength(43);
    expect(LOAN_BOOK_COLUMNS.map((c) => c.header)).toEqual(EXPECTED_HEADERS);
    LOAN_BOOK_COLUMNS.forEach((c, i) => expect(c.col).toBe(columnLetter(i)));
    expect(LOAN_BOOK_COLUMNS[42].col).toBe('AQ');
  });

  test('payments ledger export columns are in specification order', () => {
    expect(PAYMENTS_LEDGER_COLUMNS.map((c) => c.header)).toEqual([
      'Payment Date', 'Loan A/C', 'Amount Received', 'UTR / Ref No', 'Payment Type', 'Remarks',
      'Customer Name', 'Due Date', 'Payment Month', 'Timing vs Due', 'Days vs Due',
    ]);
  });

  test('CSV header and values match the computed rows', async () => {
    const out = await exportLoanBook(AS_ON, {}, 'csv');
    expect(out).toMatchObject({ format: 'csv', fileName: 'Loan_Book_MIS_2026-09-30.csv', rowCount: 2 });
    const lines = out.body.split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(EXPECTED_HEADERS.map((h) => (/[",]/.test(h) ? `"${h}"` : h)).join(','));
    expect(lines[1]).toContain('"Asha, ""A"""');
    expect(lines[1]).toContain(',Pre-closed,');
    expect(lines[1].endsWith(',Closed,OK')).toBe(true);
    expect(lines[2]).toMatch(/Missing CM ID; Invalid PAN/);
  });

  test('XLSX values match rows, dates are real Excel dates', async () => {
    const out = await exportLoanBook(AS_ON, {}, 'xlsx');
    expect(out.fileName).toBe('Loan_Book_MIS_2026-09-30.xlsx');
    const wb = XLSX.read(out.body, { type: 'buffer', cellNF: true });
    expect(wb.SheetNames).toEqual(['Loan Book', 'Report Info']);
    const sheet = wb.Sheets['Loan Book'];
    const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true });
    expect(aoa[0]).toEqual(EXPECTED_HEADERS);

    const col = (header) => EXPECTED_HEADERS.indexOf(header);
    expect(aoa[1][col('Loan A/C')]).toBe('LAN1');
    expect(aoa[1][col('Rebate / Waiver')]).toBe(600);
    expect(aoa[1][col('Outstanding')]).toBe(0);
    expect(aoa[1][col('Status')]).toBe('Closed');
    expect(aoa[1][col('AARSH Loan Number')]).toBe('AARSH-9');
    expect(aoa[1][col('ROI (per day)')]).toBe(0.01);
    expect(aoa[1][col('Disbursal Date')]).toBe(toExcelSerial('2026-08-07', 'date'));
    expect(aoa[2][col('Outstanding')]).toBe(12000);
    expect(aoa[2][col('Loan Type')]).toBe('Repeat');

    const dueCell = sheet[`Y2`];
    expect(dueCell.t).toBe('n');
    expect(dueCell.z).toBe('dd-mm-yyyy');
    expect(sheet['!autofilter'].ref).toBe('A1:AQ3');
  });

  test('toExcelSerial is timezone independent', () => {
    expect(toExcelSerial('1900-03-01', 'date')).toBe(61);
    expect(toExcelSerial('2026-09-01', 'month')).toBe(toExcelSerial('2026-09', 'month'));
    expect(toExcelSerial(null, 'date')).toBeNull();
  });
});
