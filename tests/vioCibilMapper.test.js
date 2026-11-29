const {
  mapVioCibilReport,
  digTrueLink,
  mapTradeline,
} = require('../services/credit/vioCibilMapper');
const { labelForAccountType } = require('../services/credit/cibilAccountTypeMaster');
const {
  labelForOwnership,
  labelForPaymentFrequency,
  labelForAssetClassification,
  labelForCreditFacilityStatus,
} = require('../services/credit/cibilTradelineFieldMasters');
const fixture = require('./fixtures/vio-cibil-truelink-sample.json');

/** Real Vio TrueLink TradeLinePartition entry shape (type on partition + GrantedTrade). */
function trueLinkPartitionEntry({
  accountTypeSymbol = '05',
  dateClosed = null,
  currentBalance = '0',
  highBalance = '4000',
  amountPastDue = '-1',
  emiAmount = '-1',
  creditLimit = '-1',
  openClosedSymbol = '',
} = {}) {
  const tradeline = {
    OpenClosed: { symbol: openClosedSymbol },
    highBalance,
    currentBalance,
    GrantedTrade: {
      AccountType: { symbol: accountTypeSymbol },
      amountPastDue,
      EMIAmount: emiAmount,
      CreditLimit: creditLimit,
    },
  };
  if (dateClosed) tradeline.dateClosed = dateClosed;
  return { Tradeline: tradeline, accountTypeSymbol };
}

describe('cibilAccountTypeMaster', () => {
  test('maps payday-relevant codes', () => {
    expect(labelForAccountType('05')).toBe('Personal Loan');
    expect(labelForAccountType(69)).toBe('Short-Term Personal Loan – Unsecured');
    expect(labelForAccountType('61')).toBe('Business Loan – Unsecured');
    expect(labelForAccountType('99')).toBe('99');
  });
});

describe('cibilTradelineFieldMasters', () => {
  test('maps ownership, payment frequency, asset class, facility status', () => {
    expect(labelForOwnership('1')).toBe('Individual');
    expect(labelForOwnership('J')).toBe('Joint');
    expect(labelForPaymentFrequency('03')).toBe('Monthly');
    expect(labelForAssetClassification('01')).toBe('Standard');
    expect(labelForAssetClassification('SMA-1')).toBe('Special Mention Account – SMA-1');
    expect(labelForCreditFacilityStatus('03')).toBe('Settled');
    expect(labelForCreditFacilityStatus('A')).toBe('Current');
    expect(labelForOwnership('99')).toBe('99');
  });
});

describe('vioCibilMapper', () => {
  test('digs TrueLink tree from sample response', () => {
    const tl = digTrueLink({ cibilData: fixture.cibilData });
    expect(tl?.Borrower?.CreditScore?.riskScore).toBe('752');
  });

  test('maps score, STPL tradeline 69, and enquiry', () => {
    const mapped = mapVioCibilReport(fixture);

    expect(mapped.score).toBe(752);
    expect(mapped.scoreName).toBe('CIBILTransUnionScore3');
    expect(mapped.htmlUrl).toContain('cibil-report.html');
    expect(mapped.borrower.name).toBe('RAVI KUMAR');
    expect(mapped.borrower.pan).toBe('AAAAA9999A');
    expect(mapped.borrower.phones).toContain('9876543210');

    expect(mapped.tradelines).toHaveLength(1);
    expect(mapped.tradelines[0].accountTypeCode).toBe('69');
    expect(mapped.tradelines[0].accountType).toBe(
      'Short-Term Personal Loan – Unsecured'
    );
    expect(mapped.tradelines[0].currentBalance).toBe(4500);
    expect(mapped.tradelines[0].sanctionedAmount).toBe(10000);

    expect(mapped.enquiries).toHaveLength(1);
    expect(mapped.enquiries[0].subscriberName).toBe('HDFC BANK');
    expect(mapped.enquiries[0].amount).toBe(100000);

    expect(mapped.summary.totalAccounts).toBe(1);
    expect(mapped.summary.activeAccounts).toBe(1);
  });

  test('handles single tradeline object (non-array)', () => {
    const single = {
      cibilData: {
        GetCustomerAssetsResponse: {
          GetCustomerAssetsSuccess: {
            Asset: {
              TrueLinkCreditReport: {
                Borrower: {
                  CreditScore: { riskScore: '700', scoreName: 'CIBILTransUnionScore3' },
                  BorrowerName: { Name: { Forename: 'A', Surname: 'B' } },
                },
                TradeLinePartition: {
                  Tradeline: {
                    AccountType: { symbol: '10' },
                    AccountCondition: { symbol: 'C' },
                    currentBalance: '0',
                    highCreditAmount: '50000',
                  },
                },
              },
            },
          },
        },
      },
    };
    const mapped = mapVioCibilReport(single);
    expect(mapped.tradelines).toHaveLength(1);
    expect(mapped.tradelines[0].accountType).toBe('Credit Card');
    expect(mapped.tradelines[0].status).toBe('closed');
  });

  test('maps nested portal Result shape with score 741 and enquiry', () => {
    const nested = {
      id: '320976',
      status: 'completed',
      data: {
        data: {
          htmlUrl: 'https://cibil-html-reports.s3.ap-south-1.amazonaws.com/sample.html',
          message: 'the verification provider Report generated successfully',
          cibilData: {
            GetCustomerAssetsResponse: {
              ResponseStatus: 'Success',
              GetCustomerAssetsSuccess: {
                Asset: {
                  TrueLinkCreditReport: {
                    Borrower: {
                      Gender: 'Male',
                      BorrowerName: {
                        Name: { Forename: 'FAIZAL', Surname: 'KHAJI MOHAMMED SHAH' },
                      },
                      CreditScore: {
                        riskScore: '741',
                        scoreName: 'CIBILTransUnionScore3',
                      },
                      IdentifierPartition: {
                        Identifier: [
                          { ID: { Id: 'FRZPK4847L', IdentifierName: 'TaxId' } },
                        ],
                      },
                    },
                    InquiryPartition: [
                      {
                        Inquiry: {
                          subscriberName: 'NEENAIMPEX',
                          inquiryDate: '2026-10-28+05:30',
                          amount: '20000',
                          inquiryType: '05',
                        },
                      },
                    ],
                    TradeLinePartition: [
                      {
                        Tradeline: {
                          AccountType: { symbol: '69' },
                          AccountCondition: { description: 'Active' },
                          creditorName: 'SAMPLE NBFC',
                          currentBalance: '3000',
                          highCreditAmount: '10000',
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      },
    };

    const mapped = mapVioCibilReport(nested);
    expect(mapped.score).toBe(741);
    expect(mapped.htmlUrl).toContain('cibil-html-reports');
    expect(mapped.borrower.name).toBe('FAIZAL KHAJI MOHAMMED SHAH');
    expect(mapped.borrower.pan).toBe('FRZPK4847L');
    expect(mapped.enquiries).toHaveLength(1);
    expect(mapped.enquiries[0].subscriberName).toBe('NEENAIMPEX');
    expect(mapped.tradelines[0].accountTypeCode).toBe('69');
    expect(mapped.summary.inquiriesTotal).toBe(1);
  });

  test('TrueLink partition: type from accountTypeSymbol + GrantedTrade, closed via dateClosed', () => {
    const mapped = mapTradeline(
      trueLinkPartitionEntry({
        accountTypeSymbol: '05',
        dateClosed: '2026-10-17+05:30',
        currentBalance: '0',
      })
    );

    expect(mapped.accountTypeCode).toBe('05');
    expect(mapped.accountType).toBe('Personal Loan');
    expect(mapped.status).toBe('closed');
    expect(mapped.dateClosed).toBe('2026-10-17');
    expect(String(mapped.status)).not.toContain('object Object');
    expect(mapped.accountCondition == null || typeof mapped.accountCondition === 'string').toBe(
      true
    );
    expect(mapped.amountPastDue).toBeNull();
    expect(mapped.emi).toBeNull();
    expect(mapped.sanctionedAmount).toBe(4000);
  });

  test('TrueLink partition: open account with empty OpenClosed → active + STPL type 69', () => {
    const mapped = mapTradeline(
      trueLinkPartitionEntry({
        accountTypeSymbol: '69',
        dateClosed: null,
        currentBalance: '4500',
        highBalance: '10000',
        amountPastDue: '0',
        emiAmount: '1500',
        creditLimit: '-1',
      })
    );

    expect(mapped.accountTypeCode).toBe('69');
    expect(mapped.accountType).toBe('Short-Term Personal Loan – Unsecured');
    expect(mapped.status).toBe('active');
    expect(mapped.dateClosed).toBeNull();
    expect(String(mapped.status)).not.toContain('object Object');
    expect(mapped.amountPastDue).toBe(0);
    expect(mapped.emi).toBe(1500);
  });

  test('TrueLink partition: type from GrantedTrade when partition symbol missing', () => {
    const mapped = mapTradeline({
      Tradeline: {
        OpenClosed: { symbol: '' },
        currentBalance: '100',
        GrantedTrade: {
          AccountType: { symbol: '10' },
          amountPastDue: '-1',
          EMIAmount: '-1',
        },
      },
    });
    expect(mapped.accountTypeCode).toBe('10');
    expect(mapped.accountType).toBe('Credit Card');
    expect(mapped.status).toBe('active');
    expect(mapped.amountPastDue).toBeNull();
  });

  test('TrueLink partition slice: open + closed KPIs > 0 and no [object Object] statuses', () => {
    const sample = {
      cibilData: {
        GetCustomerAssetsResponse: {
          GetCustomerAssetsSuccess: {
            Asset: {
              TrueLinkCreditReport: {
                Borrower: {
                  CreditScore: { riskScore: '710', scoreName: 'CIBILTransUnionScore3' },
                  BorrowerName: { Name: { Forename: 'TEST', Surname: 'USER' } },
                },
                TradeLinePartition: [
                  trueLinkPartitionEntry({
                    accountTypeSymbol: '05',
                    dateClosed: '2026-10-17+05:30',
                    currentBalance: '0',
                  }),
                  trueLinkPartitionEntry({
                    accountTypeSymbol: '69',
                    dateClosed: null,
                    currentBalance: '3000',
                    highBalance: '10000',
                    amountPastDue: '0',
                    emiAmount: '500',
                  }),
                  trueLinkPartitionEntry({
                    accountTypeSymbol: '10',
                    dateClosed: null,
                    currentBalance: '12000',
                    highBalance: '50000',
                    amountPastDue: '-1',
                    creditLimit: '50000',
                  }),
                ],
              },
            },
          },
        },
      },
    };

    const mapped = mapVioCibilReport(sample);
    expect(mapped.tradelines).toHaveLength(3);
    expect(mapped.summary.totalAccounts).toBe(3);
    expect(mapped.summary.closedAccounts).toBe(1);
    expect(mapped.summary.activeAccounts).toBe(2);
    expect(mapped.summary.activeAccounts + mapped.summary.closedAccounts).toBeGreaterThan(0);

    for (const tl of mapped.tradelines) {
      expect(typeof tl.status).toBe('string');
      expect(tl.status).not.toContain('object Object');
      expect(tl.accountType).toBeTruthy();
      expect(tl.accountType).not.toBe('—');
    }

    expect(mapped.tradelines[0].accountType).toBe('Personal Loan');
    expect(mapped.tradelines[0].status).toBe('closed');
    expect(mapped.tradelines[1].accountType).toBe(
      'Short-Term Personal Loan – Unsecured'
    );
    expect(mapped.tradelines[1].status).toBe('active');
    expect(mapped.tradelines[2].accountType).toBe('Credit Card');
    expect(mapped.tradelines[2].sanctionedAmount).toBe(50000);
  });

  test('maps ownership, payment frequency, asset class, facility status labels', () => {
    const mapped = mapTradeline({
      accountTypeSymbol: '69',
      Tradeline: {
        OpenClosed: { symbol: '' },
        currentBalance: '3000',
        AccountDesignator: { symbol: '1' },
        PaymentFrequency: { symbol: '03' },
        AssetClassification: { symbol: '01' },
        CreditFacilityStatus: { symbol: '03' },
        GrantedTrade: {
          AccountType: { symbol: '69' },
          amountPastDue: '0',
          EMIAmount: '500',
        },
      },
    });

    expect(mapped.ownershipCode).toBe('1');
    expect(mapped.ownership).toBe('Individual');
    expect(mapped.paymentFrequencyCode).toBe('03');
    expect(mapped.paymentFrequency).toBe('Monthly');
    expect(mapped.assetClassificationCode).toBe('01');
    expect(mapped.assetClassification).toBe('Standard');
    expect(mapped.creditFacilityStatusCode).toBe('03');
    expect(mapped.creditFacilityStatus).toBe('Settled');
    expect(String(mapped.ownership)).not.toContain('object Object');
    expect(String(mapped.creditFacilityStatus)).not.toContain('object Object');
  });

  test('maps letter ownership J → Joint; missing fields stay null-safe', () => {
    const mapped = mapTradeline({
      Tradeline: {
        OpenClosed: { symbol: '' },
        currentBalance: '100',
        AccountDesignator: { symbol: 'J' },
        GrantedTrade: { AccountType: { symbol: '05' } },
      },
    });

    expect(mapped.ownership).toBe('Joint');
    expect(mapped.ownershipCode).toBe('J');
    expect(mapped.paymentFrequency).toBeNull();
    expect(mapped.assetClassification).toBeNull();
    expect(mapped.creditFacilityStatus == null || typeof mapped.creditFacilityStatus === 'string').toBe(
      true
    );
    expect(String(mapped.status)).not.toContain('object Object');
  });

  test('falls back facility status from AccountCondition Active → Current', () => {
    const mapped = mapTradeline({
      Tradeline: {
        AccountType: { symbol: '69' },
        AccountCondition: { symbol: 'A', description: 'Active' },
        currentBalance: '4500',
        highCreditAmount: '10000',
      },
    });
    expect(mapped.status).toBe('active');
    expect(mapped.creditFacilityStatus).toBe('Current');
    expect(typeof mapped.creditFacilityStatus).toBe('string');
  });
});
