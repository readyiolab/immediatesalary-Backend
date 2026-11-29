const {
  EXCEL_REPORT_HEADERS,
  canonicalToExcelRow,
} = require('../modules/cibil/config/excelReportColumns');
const { createCanonicalShell } = require('../modules/cibil/models/canonicalModel');

describe('CIBIL Excel report columns', () => {
  test('header count and key columns', () => {
    expect(EXCEL_REPORT_HEADERS).toHaveLength(74);
    expect(EXCEL_REPORT_HEADERS[0]).toBe('Consumer Name');
    expect(EXCEL_REPORT_HEADERS[3]).toBe('Income Tax Id Number');
    expect(EXCEL_REPORT_HEADERS[35]).toBe('Current/NewAccountNumber');
    expect(EXCEL_REPORT_HEADERS[EXCEL_REPORT_HEADERS.length - 1]).toBe('NregaCardNo');
  });

  test('maps sample female row and keeps empty passport columns', () => {
    const canon = createCanonicalShell();
    canon.consumer.name = 'MANJU SURESH KRIPLANI';
    canon.consumer.dob = '19071985';
    canon.consumer.gender = '01';
    canon.identification.pan = 'APWPK3296H';
    canon.contact.mobile = '9987191284';
    canon.contact.email_1 = 'manju.kriplani@gmail.com';
    canon.address.line_1 = 'Goregaon West Mumbai';
    canon.address.state_code_1 = '13';
    canon.address.pin_code_1 = '400079';
    canon.account.account_number = 'IR202608250001';
    canon.account.account_type = '05';
    canon.account.ownership_indicator = '1';
    canon.account.date_opened = '25082026';
    canon.account.high_credit = '10000';
    canon.account.current_balance = '10000';
    canon.account.amount_overdue = '0';
    canon.account.dpd = '000';
    canon.account.occupation_code = '01';
    canon.account.income = '70000';

    const row = canonicalToExcelRow(canon, { memberId: 'NBTEST', shortName: 'TEST' });
    expect(row['Consumer Name']).toBe('MANJU SURESH KRIPLANI');
    expect(row.Gender).toBe('01');
    expect(row['Income Tax Id Number']).toBe('APWPK3296H');
    expect(row['Passport Number']).toBe('');
    expect(row['Current/New Reporting Member Code']).toBe('NBTEST');
    expect(row['Current/NewAccountNumber']).toBe('IR202608250001');
    expect(Object.keys(row)).toHaveLength(EXCEL_REPORT_HEADERS.length);
  });
});
