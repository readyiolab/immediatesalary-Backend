jest.mock('../services/payment/razorpayClient', () => ({
  assertKeysConfigured: jest.fn(),
  request: jest.fn(),
}));

const razorpayClient = require('../services/payment/razorpayClient');
const razorpayMandateService = require('../services/payment/razorpayMandateService');

describe('razorpayMandateService.fetchToken', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('calls GET /customers/:customerId/tokens/:tokenId (not /tokens/:tokenId)', async () => {
    razorpayClient.request.mockResolvedValueOnce({ id: 'token_ABC', status: 'confirmed' });

    const res = await razorpayMandateService.fetchToken('token_ABC', 'cust_123');

    expect(razorpayClient.request).toHaveBeenCalledWith(
      'GET',
      '/customers/cust_123/tokens/token_ABC'
    );
    expect(res).toEqual({ id: 'token_ABC', status: 'confirmed' });
  });

  test('throws 400 when customerId is missing instead of calling invalid /tokens route', async () => {
    await expect(razorpayMandateService.fetchToken('token_ABC')).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(razorpayClient.request).not.toHaveBeenCalled();
  });

  test('fetchTokenByPayment falls back to GET /payments/:id then customer token route', async () => {
    razorpayClient.request
      .mockRejectedValueOnce(new Error('no Route matched with those values'))
      .mockResolvedValueOnce({ id: 'pay_1', token_id: 'token_XYZ', customer_id: 'cust_9' })
      .mockResolvedValueOnce({ id: 'token_XYZ', status: 'confirmed' });

    const res = await razorpayMandateService.fetchTokenByPayment('pay_1');

    expect(razorpayClient.request).toHaveBeenNthCalledWith(1, 'GET', '/payments/pay_1/token');
    expect(razorpayClient.request).toHaveBeenNthCalledWith(2, 'GET', '/payments/pay_1');
    expect(razorpayClient.request).toHaveBeenNthCalledWith(
      3,
      'GET',
      '/customers/cust_9/tokens/token_XYZ'
    );
    expect(res).toEqual({ id: 'token_XYZ', status: 'confirmed' });
  });
});
