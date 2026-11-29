jest.mock('../config/dotenvConfig', () => ({
  vioApiBaseUrl: 'https://vio-api.example.test/api/external/v1',
  vioApiKey: 'vt_test_key_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  vioPollIntervalMs: 10,
  vioPollTimeoutMs: 2000,
}));

const mockPost = jest.fn();
const mockGet = jest.fn();

jest.mock('../utils/infra/retry', () => ({
  createRetriableAxios: () => ({
    post: (...args) => mockPost(...args),
    get: (...args) => mockGet(...args),
  }),
}));

const {
  buildCibilPayload,
  runCibilCheck,
  normalizeVioGender,
  unwrapCheckPayload,
} = require('../services/vio/vioClient');

describe('vioClient buildCibilPayload', () => {
  test('builds required-only payload with consent Y', () => {
    const payload = buildCibilPayload({
      referenceId: 'LM000123',
      name: 'Ravi Kumar',
      pan: 'aaaaa9999a',
      mobile: '919876543210',
      dateOfBirth: '1990-08-15',
      gender: 'male',
    });

    expect(payload).toEqual({
      reference_id: 'LM000123',
      input: {
        name: 'Ravi Kumar',
        pan: 'AAAAA9999A',
        mobile: '9876543210',
        dateOfBirth: '1990-08-15',
        gender: 'Male',
        consent: 'Y',
      },
    });
    expect(payload.input.email).toBeUndefined();
    expect(payload.input.address).toBeUndefined();
    expect(payload.input.city).toBeUndefined();
    expect(payload.input.postalCode).toBeUndefined();
    expect(payload.input.state).toBeUndefined();
  });

  test('rejects missing required fields', () => {
    expect(() =>
      buildCibilPayload({
        referenceId: 'X',
        name: 'Ravi',
        pan: 'AAAAA9999A',
        mobile: '9876543210',
        dateOfBirth: '',
        gender: 'Male',
      })
    ).toThrow(/dateOfBirth/);
  });

  test('normalizes gender enum', () => {
    expect(normalizeVioGender('f')).toBe('Female');
    expect(normalizeVioGender('Other')).toBe('Other');
    expect(normalizeVioGender('')).toBeNull();
  });
});

describe('vioClient runCibilCheck poll', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockReset();
  });

  test('submits 202 then polls until completed', async () => {
    mockPost.mockResolvedValue({
      status: 202,
      data: { id: 'chk_123', status: 'queued' },
    });
    mockGet
      .mockResolvedValueOnce({
        status: 200,
        data: { id: 'chk_123', status: 'processing' },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'chk_123',
          status: 'completed',
          data: {
            htmlUrl: 'https://example.com/report.html',
            message: 'ok',
            cibilData: { GetCustomerAssetsResponse: { ResponseStatus: 'Success' } },
          },
        },
      });

    const result = await runCibilCheck({
      referenceId: 'LM000123',
      name: 'Ravi Kumar',
      pan: 'AAAAA9999A',
      mobile: '9876543210',
      dateOfBirth: '1990-08-15',
      gender: 'Male',
    });

    expect(mockPost).toHaveBeenCalledTimes(1);
    const [url, body, opts] = mockPost.mock.calls[0];
    expect(url).toContain('/checks/cibil');
    expect(opts.headers['X-API-Key']).toMatch(/^vt_/);
    expect(body.input.consent).toBe('Y');
    expect(body.input.address).toBeUndefined();

    expect(mockGet).toHaveBeenCalled();
    expect(result.checkId).toBe('chk_123');
    expect(result.status).toBe('completed');
    expect(result.htmlUrl).toBe('https://example.com/report.html');
    expect(result.cibilData).toBeTruthy();
  });

  test('surfaces failed poll error', async () => {
    mockPost.mockResolvedValue({
      status: 202,
      data: { id: 'chk_fail', status: 'queued' },
    });
    mockGet.mockResolvedValue({
      status: 200,
      data: {
        id: 'chk_fail',
        status: 'failed',
        error: 'Unable to confidently match the subject',
      },
    });

    await expect(
      runCibilCheck({
        referenceId: 'LM000123',
        name: 'Ravi Kumar',
        pan: 'AAAAA9999A',
        mobile: '9876543210',
        dateOfBirth: '1990-08-15',
        gender: 'Male',
      })
    ).rejects.toMatchObject({
      code: 'VIO_CIBIL_FAILED',
      message: expect.stringMatching(/confidently match/i),
    });
  });

  test('unwraps portal Result nested as data.data.{htmlUrl,cibilData}', async () => {
    mockPost.mockResolvedValue({
      status: 202,
      data: { id: '320976', status: 'queued' },
    });
    mockGet.mockResolvedValue({
      status: 200,
      data: {
        id: '320976',
        status: 'completed',
        // Vio dashboard "Result" is itself { data: { htmlUrl, cibilData } }
        data: {
          data: {
            htmlUrl:
              'https://cibil-html-reports.s3.ap-south-1.amazonaws.com/cibil-html-reports/PROD/sample.html',
            message: 'the verification provider Report generated successfully',
            cibilData: {
              GetCustomerAssetsResponse: {
                ResponseStatus: 'Success',
                GetCustomerAssetsSuccess: {
                  Asset: {
                    TrueLinkCreditReport: {
                      Borrower: {
                        CreditScore: { riskScore: '741', scoreName: 'CIBILTransUnionScore3' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const result = await runCibilCheck({
      referenceId: 'LM000072',
      name: 'Faizal Khaji',
      pan: 'FRZPK4847L',
      mobile: '9515541676',
      dateOfBirth: '1997-06-02',
      gender: 'Male',
    });

    expect(result.checkId).toBe('320976');
    expect(result.htmlUrl).toContain('cibil-html-reports');
    expect(result.message).toMatch(/generated successfully/i);
    expect(result.cibilData?.GetCustomerAssetsResponse?.ResponseStatus).toBe('Success');
    expect(
      result.cibilData.GetCustomerAssetsResponse.GetCustomerAssetsSuccess.Asset
        .TrueLinkCreditReport.Borrower.CreditScore.riskScore
    ).toBe('741');
  });
});

describe('unwrapCheckPayload', () => {
  test('peels double-nested data wrappers', () => {
    const payload = unwrapCheckPayload({
      id: '1',
      status: 'completed',
      data: {
        data: {
          htmlUrl: 'https://example.com/r.html',
          cibilData: { GetCustomerAssetsResponse: {} },
        },
      },
    });
    expect(payload.htmlUrl).toBe('https://example.com/r.html');
    expect(payload.cibilData).toBeTruthy();
  });
});
