jest.mock('axios', () => ({
  post: jest.fn(),
}));

jest.mock('../config/dotenvConfig', () => ({
  digitapClientId: 'test-client',
  digitapClientSecret: 'test-secret',
  digitapPanAadhaarBaseUrl: 'https://svcdemo.digitap.work/',
}));

const axios = require('axios');
const { verifyPanAadhaarLink, ENDPOINT } = require('../services/kyc/digitapPanAadhaarLinkService');

describe('Digitap PAN-Aadhaar link service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('posts validated PAN and Aadhaar with Basic Auth and reports linked only for LINK-001', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        http_response_code: 200,
        result_code: 101,
        request_id: 'request-1',
        result: {
          code: 'LINK-001',
          message: 'Is already linked to given Aadhaar',
        },
      },
    });

    const result = await verifyPanAadhaarLink({
      pan: 'abcde1234f',
      aadhaar: '1234-5678-9012',
      clientRefNum: 'ref-1',
    });

    expect(axios.post).toHaveBeenCalledWith(
      `https://svcdemo.digitap.work${ENDPOINT}`,
      {
        client_ref_num: 'ref-1',
        pan: 'ABCDE1234F',
        aadhaar: '123456789012',
      },
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: `Basic ${Buffer.from('test-client:test-secret').toString('base64')}`,
        }),
      })
    );
    expect(result).toMatchObject({
      linked: true,
      inProgress: false,
      linkCode: 'LINK-001',
      resultCode: 101,
      requestId: 'request-1',
    });
    expect(JSON.stringify(result)).not.toContain('123456789012');
  });

  test('does not treat a non-linked business result as verified', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        http_response_code: 200,
        result_code: 101,
        result: { code: 'LINK-002', message: 'PAN not linked with Aadhaar' },
      },
    });

    const result = await verifyPanAadhaarLink({
      pan: 'ABCDE1234F',
      aadhaar: '123456789012',
    });

    expect(result.linked).toBe(false);
    expect(result.inProgress).toBe(false);
    expect(result.linkCode).toBe('LINK-002');
  });

  test('reports LINK-011 as in progress without treating it as success', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        http_response_code: 200,
        result_code: 104,
        result: { code: 'LINK-011', message: 'Request is in progress' },
      },
    });

    const result = await verifyPanAadhaarLink({
      pan: 'ABCDE1234F',
      aadhaar: '123456789012',
    });

    expect(result).toMatchObject({ linked: false, inProgress: true, linkCode: 'LINK-011' });
  });

  test('rejects invalid input without calling Digitap', async () => {
    await expect(
      verifyPanAadhaarLink({ pan: 'BADPAN', aadhaar: '123456789012' })
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      verifyPanAadhaarLink({ pan: 'ABCDE1234F', aadhaar: '1234' })
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(axios.post).not.toHaveBeenCalled();
  });

  test('rejects incomplete upstream responses instead of treating them as a mismatch', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: { http_response_code: 200, result: { message: 'Unexpected response' } },
    });

    await expect(
      verifyPanAadhaarLink({ pan: 'ABCDE1234F', aadhaar: '123456789012' })
    ).rejects.toMatchObject({ statusCode: 502, code: 'DIGITAP_PAN_AADHAAR_RESPONSE' });
  });
});
