const service = require('../services/publicRepaymentService');

function sendError(res, err, fallback = 'Request failed') {
  const status = err.statusCode || 500;
  return res.status(status).json({
    status: 0,
    message: err.message || fallback,
    code: err.code || undefined,
  });
}

function bearer(req) {
  return req.headers.authorization || req.headers['x-repayment-token'] || req.body?.repaymentToken;
}

exports.lookupPan = async (req, res) => {
  try {
    const data = await service.lookupByPan(req.body?.pan);
    return res.json({ status: 1, message: 'PAN found', data });
  } catch (err) {
    return sendError(res, err, 'PAN lookup failed');
  }
};

exports.sendOtp = async (req, res) => {
  try {
    const data = await service.sendOtp(req.body?.lookupSessionId);
    return res.json({ status: 1, message: 'OTP sent', data });
  } catch (err) {
    return sendError(res, err, 'Failed to send OTP');
  }
};

exports.verifyOtp = async (req, res) => {
  try {
    const data = await service.verifyOtp(req.body?.lookupSessionId, req.body?.otp);
    return res.json({ status: 1, message: 'OTP verified', data });
  } catch (err) {
    return sendError(res, err, 'OTP verification failed');
  }
};

exports.listLoans = async (req, res) => {
  try {
    const session = service.verifyRepaymentToken(bearer(req));
    const data = await service.listLoansForUser(session.userId);
    return res.json({ status: 1, message: 'Loans', data });
  } catch (err) {
    return sendError(res, err, 'Failed to load loans');
  }
};

exports.pay = async (req, res) => {
  try {
    const session = service.verifyRepaymentToken(bearer(req));
    const data = await service.initiatePay({
      userId: session.userId,
      applicationId: Number(req.body?.applicationId),
      repaymentId: Number(req.body?.repaymentId),
      mode: req.body?.mode || 'full',
      amount: req.body?.amount,
    });
    return res.json({ status: 1, message: 'Payment initiated', data });
  } catch (err) {
    return sendError(res, err, 'Failed to initiate payment');
  }
};

exports.receipt = async (req, res) => {
  try {
    const session = service.verifyRepaymentToken(bearer(req));
    const data = await service.getReceipt(session.userId, req.params.txnid);
    return res.json({ status: 1, message: 'Receipt', data });
  } catch (err) {
    return sendError(res, err, 'Receipt not found');
  }
};

/** Public company UPI / bank details for the marketing website repay page. */
exports.companyPaymentInfo = async (_req, res) => {
  try {
    const data = {
      bankName: process.env.COMPANY_BANK_NAME || 'UTKARSH SMALL FINANCE BANK LTD',
      accountName: process.env.COMPANY_ACCOUNT_NAME || 'LENDIGO MICROCARE FOUNDATION',
      accountNumber: process.env.COMPANY_ACCOUNT_NUMBER || '1612020000000462',
      ifscCode: process.env.COMPANY_IFSC_CODE || 'UTKS0001612',
      branchName: process.env.COMPANY_BRANCH_NAME || '',
      upiId: process.env.COMPANY_UPI_ID || 'akmef70147219@barodampay',
    };
    return res.json({ status: 1, message: 'Company payment info', data });
  } catch (err) {
    return sendError(res, err, 'Failed to load payment details');
  }
};
