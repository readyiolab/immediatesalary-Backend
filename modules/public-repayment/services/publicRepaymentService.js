/**
 * Guest repayment: PAN → OTP → loan details → Razorpay Checkout or Easebuzz (server-verified).
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const moment = require('moment');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const config = require('../../../config/dotenvConfig');
const { PENAL_INTEREST_RATE } = require('../../../config/constants');
const { publicLoanRef } = require('../../../utils/identity/customerIdentity');
const { getDbTimestamp } = require('../../../utils/common/helpers');
const authService = require('../../auth/services/authService');
const partPaymentService = require('../../loan/services/repayment/partPaymentService');
const easebuzzPaymentService = require('../../../services/payment/easebuzzPaymentGatewayService');
const easebuzzEasyCollectService = require('../../../services/payment/easebuzzEasyCollectService');
const razorpayPaymentService = require('../../../services/payment/razorpayPaymentService');

const LOOKUP_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL = '30m';
const lookupStore = new Map(); // lookupSessionId -> { userId, mobile, pan, expiresAt }

const toJson = (value) => JSON.stringify(value || {});
const amountsMatch = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;

function normalizePan(pan) {
  return String(pan || '').trim().toUpperCase();
}

function isValidPan(pan) {
  return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(normalizePan(pan));
}

function maskMobile(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '').slice(-10);
  if (digits.length !== 10) return '******';
  return `${digits.slice(0, 2)}******${digits.slice(-2)}`;
}

function pruneLookups() {
  const now = Date.now();
  for (const [key, value] of lookupStore.entries()) {
    if (!value?.expiresAt || value.expiresAt < now) lookupStore.delete(key);
  }
}

async function findUserByPan(pan) {
  const normalized = normalizePan(pan);
  const profile = await db.query(
    `SELECT up.user_id, up.full_name, up.mobile AS profile_mobile, u.mobile AS user_mobile, u.email
     FROM ${TABLES.USER_PROFILES} up
     JOIN ${TABLES.USERS} u ON u.id = up.user_id
     WHERE UPPER(REPLACE(COALESCE(up.pancard, ''), ' ', '')) = ?
     ORDER BY up.user_id DESC
     LIMIT 1`,
    [normalized]
  );
  if (profile) return profile;

  // Fallback: pan verifications table
  const panRow = await db.query(
    `SELECT pv.user_id, up.full_name, up.mobile AS profile_mobile, u.mobile AS user_mobile, u.email
     FROM ${TABLES.PAN_VERIFICATIONS} pv
     JOIN ${TABLES.USERS} u ON u.id = pv.user_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = pv.user_id
     WHERE UPPER(REPLACE(COALESCE(pv.pan_number, ''), ' ', '')) = ?
     ORDER BY pv.id DESC
     LIMIT 1`,
    [normalized]
  ).catch(() => null);
  return panRow || null;
}

async function lookupByPan(pan) {
  pruneLookups();
  if (!isValidPan(pan)) {
    const err = new Error('Invalid PAN format. Use format ABCDE1234F');
    err.statusCode = 400;
    throw err;
  }
  const user = await findUserByPan(pan);
  if (!user) {
    const err = new Error('No customer found for this PAN');
    err.statusCode = 404;
    throw err;
  }
  const mobile = String(user.user_mobile || user.profile_mobile || '').replace(/\D/g, '').slice(-10);
  if (!/^[6-9]\d{9}$/.test(mobile)) {
    const err = new Error('Registered mobile number is missing for this customer');
    err.statusCode = 400;
    throw err;
  }

  const lookupSessionId = crypto.randomBytes(16).toString('hex');
  lookupStore.set(lookupSessionId, {
    userId: Number(user.user_id),
    mobile,
    pan: normalizePan(pan),
    fullName: user.full_name || null,
    expiresAt: Date.now() + LOOKUP_TTL_MS,
  });

  return {
    lookupSessionId,
    mobileMasked: maskMobile(mobile),
    customerNameMasked: user.full_name
      ? `${String(user.full_name).split(/\s+/)[0]} ${String(user.full_name).split(/\s+/).slice(-1)[0]?.[0] || ''}.`
      : 'Customer',
  };
}

async function sendOtp(lookupSessionId) {
  pruneLookups();
  const session = lookupStore.get(String(lookupSessionId || ''));
  if (!session || session.expiresAt < Date.now()) {
    const err = new Error('PAN lookup session expired. Enter PAN again.');
    err.statusCode = 410;
    throw err;
  }
  // Reuse login OTP pipeline (SMS + rate limits)
  const result = await authService.login(session.mobile, 'public-repayment');
  return {
    lookupSessionId,
    mobileMasked: maskMobile(session.mobile),
    expiresIn: result.expiresIn || 300,
  };
}

async function verifyOtp(lookupSessionId, otp) {
  pruneLookups();
  const session = lookupStore.get(String(lookupSessionId || ''));
  if (!session || session.expiresAt < Date.now()) {
    const err = new Error('PAN lookup session expired. Enter PAN again.');
    err.statusCode = 410;
    throw err;
  }
  // Validates OTP via auth stack; discard full login tokens — issue repayment-scoped JWT only.
  const loginResult = await authService.verifyLoginOTP(session.mobile, String(otp || '').trim());
  if (Number(loginResult?.user?.id) && Number(loginResult.user.id) !== Number(session.userId)) {
    const err = new Error('OTP does not match this PAN');
    err.statusCode = 403;
    throw err;
  }
  lookupStore.delete(String(lookupSessionId));

  const token = jwt.sign(
    {
      scope: 'public_repayment',
      userId: session.userId,
      pan: session.pan,
    },
    config.jwtSecret,
    { expiresIn: SESSION_TTL }
  );

  return {
    repaymentToken: token,
    expiresIn: 30 * 60,
    customerNameMasked: session.fullName
      ? `${String(session.fullName).split(/\s+/)[0]} ${String(session.fullName).split(/\s+/).slice(-1)[0]?.[0] || ''}.`
      : 'Customer',
  };
}

function verifyRepaymentToken(token) {
  if (!token) {
    const err = new Error('Repayment session required');
    err.statusCode = 401;
    throw err;
  }
  try {
    const payload = jwt.verify(String(token).replace(/^Bearer\s+/i, ''), config.jwtSecret);
    if (payload.scope !== 'public_repayment' || !payload.userId) {
      throw new Error('Invalid session');
    }
    return payload;
  } catch {
    const err = new Error('Repayment session expired or invalid. Verify OTP again.');
    err.statusCode = 401;
    throw err;
  }
}

async function listLoansForUser(userId) {
  const loans = await db.queryAll(
    `SELECT id, lead_id, loan_account_number, application_status, principal_amount, approved_amount,
            disbursement_amount, total_repayment_amount, due_date, disbursed_at, closed_at
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE user_id = ?
       AND application_status IN ('disbursed', 'closed', 'closed_without_full_penalty', 'settlement_closed', 'defaulted')
     ORDER BY id DESC
     LIMIT 20`,
    [userId]
  );

  const profile = await db.select(TABLES.USER_PROFILES, 'full_name', 'user_id = ?', [userId]);
  const results = [];

  for (const loan of loans || []) {
    const emis = await db.queryAll(
      `SELECT id, emi_number, amount, penalty_component, due_date, status, paid_at, utr_number
       FROM ${TABLES.REPAYMENTS}
       WHERE loan_application_id = ?
       ORDER BY due_date ASC, id ASC`,
      [loan.id]
    );
    const open = (emis || []).filter((e) => ['pending', 'overdue', 'under_review'].includes(String(e.status)));
    const next = open[0] || null;
    let overdueAmount = 0;
    let outstanding = 0;
    for (const emi of open) {
      const paidSoFar = await partPaymentService.getPartialCreditForRepayment(emi).catch(() => 0);
      const isOverdue =
        emi.status === 'overdue' || (emi.due_date && moment(emi.due_date).isBefore(moment(), 'day'));
      const daysOverdue = isOverdue && emi.due_date
        ? Math.max(0, moment().startOf('day').diff(moment(emi.due_date).startOf('day'), 'days'))
        : 0;
      const penalty = Math.max(
        Number(emi.penalty_component || 0),
        isOverdue ? Math.round(Number(emi.amount) * (PENAL_INTEREST_RATE || 0.002) * daysOverdue * 100) / 100 : 0
      );
      const due = Math.max(0, Math.round((Number(emi.amount) + penalty - Number(paidSoFar || 0)) * 100) / 100);
      outstanding += due;
      if (isOverdue) overdueAmount += due;
    }

    results.push({
      applicationId: loan.id,
      loanAccountNumber: loan.loan_account_number || null,
      applicationRef: publicLoanRef(loan),
      customerName: profile?.full_name || null,
      status: loan.application_status,
      loanAmount: Number(loan.approved_amount || loan.principal_amount || 0),
      disbursedAmount: Number(loan.disbursement_amount || 0),
      expectedRepayment: Number(loan.total_repayment_amount || 0),
      outstandingAmount: Math.round(outstanding * 100) / 100,
      overdueAmount: Math.round(overdueAmount * 100) / 100,
      nextEmi: next
        ? {
            repaymentId: next.id,
            emiNumber: next.emi_number,
            amount: Number(next.amount),
            dueDate: next.due_date,
            status: next.status,
          }
        : null,
      paymentHistory: (emis || [])
        .filter((e) => e.status === 'paid')
        .map((e) => ({
          repaymentId: e.id,
          emiNumber: e.emi_number,
          amount: Number(e.amount) + Number(e.penalty_component || 0),
          paidAt: e.paid_at,
          utr: e.utr_number || null,
          status: e.status,
        })),
      disbursedAt: loan.disbursed_at,
      dueDate: loan.due_date,
    });
  }

  return { loans: results };
}

async function initiatePay({ userId, applicationId, repaymentId, mode = 'full', amount }) {
  const useRazorpay = Boolean(config.razorpayPgEnabled);
  const useEasebuzz = Boolean(config.easebuzzPaymentEnabled) && !useRazorpay;
  if (!useRazorpay && !useEasebuzz) {
    const err = new Error('Online payment is not enabled');
    err.statusCode = 503;
    throw err;
  }
  if (useRazorpay) {
    try {
      razorpayPaymentService.assertReady();
    } catch (cfgErr) {
      const err = new Error(cfgErr.message || 'Razorpay is not configured');
      err.statusCode = cfgErr.statusCode || 503;
      throw err;
    }
  }

  const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
  if (!application || Number(application.user_id) !== Number(userId)) {
    const err = new Error('Loan not found');
    err.statusCode = 404;
    throw err;
  }

  const repayment = await db.select(
    TABLES.REPAYMENTS,
    '*',
    'id = ? AND loan_application_id = ?',
    [repaymentId, applicationId]
  );
  if (!repayment || !['pending', 'overdue'].includes(String(repayment.status).toLowerCase())) {
    const err = new Error('This repayment is no longer available for payment');
    err.statusCode = 409;
    throw err;
  }

  const isPartPayment = mode === 'part';
  const isOverdue =
    repayment.status === 'overdue' || (repayment.due_date && moment(repayment.due_date).isBefore(moment(), 'day'));
  const storedPenalty = parseFloat(repayment.penalty_component || 0);
  const daysOverdue =
    isOverdue && repayment.due_date
      ? Math.max(0, moment().startOf('day').diff(moment(repayment.due_date).startOf('day'), 'days'))
      : 0;
  const realtimePenalty = isOverdue
    ? Math.round(Number(repayment.amount) * (PENAL_INTEREST_RATE || 0.002) * daysOverdue * 100) / 100
    : 0;
  const penaltyAmount = Math.max(storedPenalty, realtimePenalty);
  const paidSoFar = await partPaymentService.getPartialCreditForRepayment(repayment);
  const fullPayable = Math.max(
    0,
    Math.round((Number(repayment.amount) + penaltyAmount - paidSoFar) * 100) / 100
  );

  let payAmount = fullPayable;
  if (isPartPayment) {
    const customAmount = Number(amount);
    if (!Number.isFinite(customAmount) || customAmount <= 0) {
      const err = new Error('Enter a valid part payment amount');
      err.statusCode = 400;
      throw err;
    }
    if (customAmount > fullPayable) {
      const err = new Error(`Amount cannot exceed outstanding ₹${fullPayable}`);
      err.statusCode = 400;
      throw err;
    }
    payAmount = customAmount;
  }

  try {
    const { hasOpenEbdrPresentment } = require('../../kyc/services/enachEligibilityService');
    if (hasOpenEbdrPresentment(repayment)) {
      const err = new Error(
        'An eNACH auto-debit is already pending for this EMI. Wait for settlement before paying online.'
      );
      err.statusCode = 409;
      throw err;
    }
  } catch (e) {
    if (e.statusCode) throw e;
  }

  const customer = await db.select(TABLES.USERS, 'email, mobile', 'id = ?', [userId]);
  const profile = await db.select(TABLES.USER_PROFILES, 'personal_email, mobile, full_name', 'user_id = ?', [userId]);
  const email = customer?.email || profile?.personal_email || 'customer@immediatesalary.com';
  const phone = customer?.mobile || profile?.mobile;
  if (!phone) {
    const err = new Error('Customer phone number is missing');
    err.statusCode = 400;
    throw err;
  }

  const txnid = `IRP${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 32);
  const fullName = profile?.full_name || 'Customer';
  const phoneDigits = String(phone).replace(/\D/g, '').slice(-10);
  const websiteBase = String(process.env.WEBSITE_URL || process.env.FRONTEND_WEBSITE_URL || 'https://immediatesalary.com')
    .split(',')[0]
    .trim()
    .replace(/\/$/, '');
  const apiBase = String(process.env.API_PUBLIC_URL || '').replace(/\/$/, '');
  const callbackUrl = `${apiBase}/api/v1/payment/easebuzz/payment/callback`;
  const useEasyCollect = config.easebuzzUseEasycollectForRepayments;

  const activeCheckout = await db
    .select(
      TABLES.PAYMENT_TRANSACTIONS,
      'merchant_txnid, easebuzz_id, razorpay_order_id, status, response_payload, amount, provider',
      "repayment_id = ? AND status IN ('initiating', 'initiated', 'verifying') AND updated_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 20 MINUTE)",
      [repaymentId]
    )
    .catch(() =>
      db.select(
        TABLES.PAYMENT_TRANSACTIONS,
        'merchant_txnid, status, response_payload, amount, provider',
        "repayment_id = ? AND status IN ('initiating', 'initiated', 'verifying') AND updated_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 20 MINUTE)",
        [repaymentId]
      )
    );

  if (useRazorpay) {
    if (
      activeCheckout?.status === 'initiated' &&
      amountsMatch(activeCheckout.amount, payAmount) &&
      activeCheckout.razorpay_order_id
    ) {
      return {
        orderId: activeCheckout.razorpay_order_id,
        amount: Math.round(Number(payAmount) * 100),
        currency: 'INR',
        keyId: config.razorpayKeyId,
        txnid: activeCheckout.merchant_txnid,
        receipt: activeCheckout.merchant_txnid,
        provider: 'razorpay',
        source: 'public_repayment',
        prefill: {
          name: fullName.slice(0, 60),
          email,
          contact: phoneDigits,
        },
        penaltyAmount,
        daysOverdue,
        isOverdue,
      };
    }
    if (activeCheckout) {
      const err = new Error('A payment attempt is already being prepared. Please retry in a moment.');
      err.statusCode = 409;
      throw err;
    }

    const amountPaise = Math.round(payAmount * 100);
    const inserted = await db.insert(TABLES.PAYMENT_TRANSACTIONS, {
      provider: 'razorpay',
      txn_type: isPartPayment ? 'part_payment' : 'one_time',
      loan_application_id: applicationId,
      repayment_id: repaymentId,
      user_id: userId,
      merchant_txnid: txnid,
      amount: payAmount.toFixed(2),
      status: 'initiating',
      payment_mode: 'razorpay_checkout',
      response_payload: toJson({ source: 'public_repayment' }),
    });

    try {
      const order = await razorpayPaymentService.createOrder({
        amountPaise,
        receipt: txnid,
        notes: {
          application_id: String(applicationId),
          repayment_id: String(repaymentId),
          mode: isPartPayment ? 'part' : 'full',
          source: 'public_repayment',
        },
        paymentCapture: 1,
      });

      await db.update(
        TABLES.PAYMENT_TRANSACTIONS,
        {
          status: 'initiated',
          razorpay_order_id: order.id,
          response_payload: toJson({ ...order, source: 'public_repayment' }),
          updated_at: getDbTimestamp(),
        },
        'id = ?',
        [inserted.insertId]
      );

      return {
        orderId: order.id,
        amount: amountPaise,
        currency: 'INR',
        keyId: config.razorpayKeyId,
        txnid,
        receipt: txnid,
        provider: 'razorpay',
        source: 'public_repayment',
        prefill: {
          name: fullName.slice(0, 60),
          email,
          contact: phoneDigits,
        },
        penaltyAmount,
        daysOverdue,
        isOverdue,
      };
    } catch (error) {
      await db.update(
        TABLES.PAYMENT_TRANSACTIONS,
        { status: 'initiation_failed', error_message: error.message },
        'id = ?',
        [inserted.insertId]
      );
      if (error.statusCode === 503) {
        const err = new Error(error.message);
        err.statusCode = 503;
        throw err;
      }
      throw error;
    }
  }

  if (!useEasebuzz) {
    const err = new Error('Easebuzz online payment is not enabled');
    err.statusCode = 503;
    throw err;
  }

  const inserted = await db.insert(TABLES.PAYMENT_TRANSACTIONS, {
    provider: 'easebuzz',
    txn_type: isPartPayment ? 'part_payment' : 'one_time',
    loan_application_id: applicationId,
    repayment_id: repaymentId,
    user_id: userId,
    merchant_txnid: txnid,
    amount: payAmount.toFixed(2),
    status: 'initiating',
    payment_mode: useEasyCollect ? 'easycollect_link' : 'hosted_checkout',
    response_payload: toJson({ source: 'public_repayment', websiteReturnBase: websiteBase }),
  });

  try {
    if (useEasyCollect) {
      const linkResult = await easebuzzEasyCollectService.createPaymentLink({
        merchant_txn: txnid,
        name: fullName.slice(0, 60),
        phone: phoneDigits,
        email,
        amount: payAmount,
        message: `EMI repayment Loan #${applicationId}`,
        udf1: String(applicationId),
        udf2: String(repaymentId),
        udf3: isPartPayment ? 'part' : 'full',
        udf4: String(penaltyAmount || 0),
        udf5: 'public_repayment',
        accept_partial_payment: isPartPayment,
        channels: ['sms', 'whatsapp'],
      });
      const paymentUrl = linkResult.data.payment_url;
      await db.update(
        TABLES.PAYMENT_TRANSACTIONS,
        {
          status: 'initiated',
          easebuzz_id: String(linkResult.data.id || ''),
          response_payload: toJson({ ...linkResult, source: 'public_repayment' }),
        },
        'id = ?',
        [inserted.insertId]
      );
      return { paymentUrl, txnid, amount: payAmount, source: 'public_repayment' };
    }

    const checkout = await easebuzzPaymentService.initiatePayment({
      txnid,
      amount: payAmount,
      productinfo: `Loan repayment ${repayment.emi_number || repaymentId}`,
      firstname: fullName.slice(0, 60),
      phone: phoneDigits,
      email,
      surl: callbackUrl,
      furl: callbackUrl,
      udf1: String(applicationId),
      udf2: String(repaymentId),
      udf3: isPartPayment ? 'part' : 'full',
      udf4: String(penaltyAmount || 0),
      udf5: 'public_repayment',
    });
    await db.update(
      TABLES.PAYMENT_TRANSACTIONS,
      {
        status: 'initiated',
        easebuzz_id: checkout.accessKey,
        response_payload: toJson({ ...checkout, source: 'public_repayment' }),
      },
      'id = ?',
      [inserted.insertId]
    );
    return { paymentUrl: checkout.paymentUrl, txnid, amount: payAmount, source: 'public_repayment' };
  } catch (error) {
    await db.update(
      TABLES.PAYMENT_TRANSACTIONS,
      { status: 'initiation_failed', error_message: error.message },
      'id = ?',
      [inserted.insertId]
    );
    throw error;
  }
}

async function getReceipt(userId, txnid) {
  const txn = await db.select(
    TABLES.PAYMENT_TRANSACTIONS,
    '*',
    'merchant_txnid = ? AND user_id = ?',
    [txnid, userId]
  );
  if (!txn) {
    const err = new Error('Payment not found');
    err.statusCode = 404;
    throw err;
  }
  return {
    txnid: txn.merchant_txnid,
    amount: Number(txn.amount),
    status: txn.status,
    paidAt: txn.updated_at || txn.created_at,
    easebuzzId: txn.easebuzz_id || null,
    razorpayOrderId: txn.razorpay_order_id || null,
    provider: txn.provider || null,
    loanApplicationId: txn.loan_application_id,
    repaymentId: txn.repayment_id,
    source: 'public_repayment',
  };
}

module.exports = {
  lookupByPan,
  sendOtp,
  verifyOtp,
  verifyRepaymentToken,
  listLoansForUser,
  initiatePay,
  getReceipt,
};
