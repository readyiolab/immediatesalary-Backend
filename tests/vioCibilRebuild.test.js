jest.mock('../config/database', () => ({
  query: jest.fn(),
  insert: jest.fn(),
  update: jest.fn(),
  select: jest.fn(),
}));

jest.mock('../config/dotenvConfig', () => ({
  vioApiKey: 'vt_test',
  nodeEnv: 'test',
}));

jest.mock('../services/credit/digitapCreditAnalyticsService', () => ({
  loadApplicantBundle: jest.fn(),
}));

jest.mock('../services/vio/vioClient', () => ({
  buildCibilPayload: jest.fn(),
  runCibilCheck: jest.fn(),
}));

const {
  isSparseParsed,
  parsedNeedsRemap,
  toApiShape,
} = require('../services/credit/vioCibilService');
const { mapVioCibilReport } = require('../services/credit/vioCibilMapper');

describe('vioCibil rebuild helpers', () => {
  test('isSparseParsed detects empty completed rows', () => {
    expect(isSparseParsed(null, null)).toBe(true);
    expect(isSparseParsed({ tradelines: [], enquiries: [] }, null)).toBe(true);
    expect(isSparseParsed({ borrower: { name: 'A' }, tradelines: [], enquiries: [] }, null)).toBe(
      false
    );
    expect(isSparseParsed({ tradelines: [], enquiries: [] }, 741)).toBe(false);
  });

  test('parsedNeedsRemap detects blank Type and [object Object] status', () => {
    expect(
      parsedNeedsRemap({
        tradelines: [
          {
            accountType: null,
            status: '[object Object]',
            ownership: '1',
            creditorName: 'DIGNERFIN',
          },
        ],
      })
    ).toBe(true);

    expect(
      parsedNeedsRemap({
        tradelines: [
          {
            accountType: 'Personal Loan',
            accountTypeCode: '05',
            status: 'active',
            ownership: 'Individual',
          },
        ],
      })
    ).toBe(false);
  });

  test('mapVioCibilReport recovers score from stored nested GET body', () => {
    // Shape persisted as result.raw from a completed poll before unwrap fix
    const storedRaw = {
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
                      BorrowerName: {
                        Name: { Forename: 'FAIZAL', Surname: 'KHAJI' },
                      },
                      CreditScore: {
                        riskScore: '741',
                        scoreName: 'CIBILTransUnionScore3',
                      },
                    },
                    InquiryPartition: [
                      {
                        Inquiry: {
                          subscriberName: 'NEENAIMPEX',
                          inquiryDate: '2026-10-28+05:30',
                          amount: '20000',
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

    const parsed = mapVioCibilReport(storedRaw);
    expect(isSparseParsed(parsed, parsed.score)).toBe(false);
    expect(parsed.score).toBe(741);
    expect(parsed.htmlUrl).toContain('cibil-html-reports');
    expect(parsed.borrower.name).toContain('FAIZAL');
    expect(parsed.enquiries).toHaveLength(1);

    const api = toApiShape(
      {
        id: 1,
        user_id: 84,
        loan_application_id: 73,
        reference_id: 'LM000072',
        vio_check_id: '320976',
        status: 'completed',
        cibil_score: parsed.score,
        html_url: parsed.htmlUrl,
        provider_message: parsed.message,
        error_message: null,
        parsed_json: JSON.stringify(parsed),
        created_at: '2026-11-03T10:54:10.000Z',
        updated_at: '2026-11-03T10:54:10.000Z',
      },
      { rebuilt: true }
    );
    expect(api.score).toBe(741);
    expect(api.rebuilt).toBe(true);
    expect(api.canRebuild).toBe(false);
  });
});
