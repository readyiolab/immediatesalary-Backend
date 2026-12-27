const config = require('../../../config/dotenvConfig');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const { successResponse, errorResponse, serverError, getDbTimestamp } = require('../../../utils/common/helpers');
const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
const mandateService = require('../../kyc/services/mandateService');
const crypto = require('crypto');
const moment = require('moment');
const { PENAL_INTEREST_RATE } = require('../../../config/constants');
const { resolveMandateMaxAmount } = require('../../../utils/mandate/mandateAmount');
const easebuzzPaymentService = require('../../../services/payment/easebuzzPaymentGatewayService');
const easebuzzEasyCollectService = require('../../../services/payment/easebuzzEasyCollectService');
const razorpayClient = require('../../../services/payment/razorpayClient');
const razorpayPaymentService = require('../../../services/payment/razorpayPaymentService');
const razorpayMandateService = require('../../../services/payment/razorpayMandateService');
const { verifyRepaymentPaid } = require('../../loan/services/repayment/repaymentVerificationService');
const partPaymentService = require('../../loan/services/repayment/partPaymentService');
const socket = require('../../../utils/infra/socket');
const { clearCache } = require('../../../middleware/cacheMiddleware');

const toJson = (value) => JSON.stringify(value || {});
const amountsMatch = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;

async function confirmRazorpayPayment(transaction, payment) {
  const status = String(payment?.status || '').toLowerCase();
  if (status !== 'captured') {
    throw new Error(`Razorpay payment is not captured (status=${status || 'unknown'}).`);
  }
  if (transaction.status === 'success') return;

  const paidAmount = Number(payment.amount || 0) / 100;
  const initiatedAmount = Number(transaction.amount);
  if (!Number.isFinite(paidAmount) || !Number.isFinite(initiatedAmount) || !amountsMatch(paidAmount, initiatedAmount)) {
    console.error(
      `[RazorpayConfirmPayment] Amount mismatch txn=${transaction.merchant_txnid} gateway=${paidAmount} initiated=${initiatedAmount}`
    );
    throw new Error('Gateway paid amount does not match initiated transaction amount.');
  }

  const utrNumber =
    payment.acquirer_data?.bank_transaction_id ||
    payment.acquirer_data?.rrn ||
    payment.id ||
    transaction.merchant_txnid;

  const repayment = transaction.repayment_id
    ? await db.select(TABLES.REPAYMENTS, '*', 'id = ?', [transaction.repayment_id])
    : null;

  let penaltyToRecord = undefined;
  if (repayment) {
    const isOverdue =
      repayment.status === 'overdue' ||
      (repayment.due_date && moment(repayment.due_date).isBefore(moment(), 'day'));
    if (isOverdue) {
      const storedPenalty = parseFloat(repayment.penalty_component || 0);
      const daysOverdue = repayment.due_date
        ? Math.max(0, moment().startOf('day').diff(moment(repayment.due_date).startOf('day'), 'days'))
        : 0;
      const realtimePenalty =
        Math.round(Number(repayment.amount) * (PENAL_INTEREST_RATE || 0.002) * daysOverdue * 100) / 100;
      penaltyToRecord = Math.max(storedPenalty, realtimePenalty);
    }
  }

  const expectedTotal = repayment ? Number(repayment.amount) + (penaltyToRecord || 0) : paidAmount;
  const isPart =
    transaction.txn_type === 'part_payment' || (repayment && paidAmount < expectedTotal - 0.01);

  if (isPart) {
    await partPaymentService.recordPartPayment(transaction.loan_application_id, null, {
      amount: paidAmount,
      paymentDate: getDbTimestamp().slice(0, 10),
      paymentMode: 'razorpay',
      referenceNo: utrNumber,
      remarks: `Online part payment via Razorpay (Txn: ${transaction.merchant_txnid})`,
    });
  } else if (transaction.repayment_id) {
    await verifyRepaymentPaid(transaction.repayment_id, null, {
      paymentMode: 'razorpay',
      utrNumber,
      paymentDate: getDbTimestamp(),
      penaltyAmount: penaltyToRecord,
    });
  }

  await db.update(
    TABLES.PAYMENT_TRANSACTIONS,
    {
      status: 'success',
      bank_ref_num: utrNumber,
      razorpay_payment_id: payment.id || null,
      razorpay_order_id: payment.order_id || transaction.razorpay_order_id || null,
      payment_mode: transaction.payment_mode || 'razorpay_checkout',
      response_payload: toJson(payment),
      updated_at: getDbTimestamp(),
    },
    'id = ?',
    transaction.id
  );

  try {
    if (transaction.user_id) {
      await clearCache(transaction.user_id);
      socket.sendToUser(transaction.user_id, 'repayment:updated', {
        loanId: transaction.loan_application_id,
        repaymentId: transaction.repayment_id,
        amount: paidAmount,
        isPartPayment: isPart,
      });
    }
    if (transaction.loan_application_id) {
      socket.sendToApplication(transaction.loan_application_id, 'application:updated', {
        loanId: transaction.loan_application_id,
        status: 'payment_received',
        amount: paidAmount,
      });
    }
    socket.sendToAdmins('payment:received', {
      loanId: transaction.loan_application_id,
      repaymentId: transaction.repayment_id,
      amount: paidAmount,
      isPartPayment: isPart,
      utrNumber,
    });
    await clearCache('analytics_shared');
  } catch (socketErr) {
    console.error('[RazorpayConfirmPayment] Realtime notify error:', socketErr.message);
  }
}

async function findMandateForRazorpayToken(tokenEntity) {
  const tokenId = tokenEntity?.id || tokenEntity?.token_id;
  const customerId = tokenEntity?.customer_id;
  const notes =
    tokenEntity?.notes && typeof tokenEntity.notes === 'object' ? tokenEntity.notes : {};
  const nachTxnId =
    notes.nach_txn_id || notes.receipt || tokenEntity?.receipt || notes.merchant_txnid || null;
  const applicationIdRaw =
    notes.application_id || notes.loan_application_id || notes.app_id || null;
  const applicationId = applicationIdRaw != null && String(applicationIdRaw).trim() !== ''
    ? Number(applicationIdRaw)
    : null;

  if (tokenId) {
    const byToken = await db
      .select(
        TABLES.MANDATE_REGISTRATIONS,
        '*',
        'razorpay_token_id = ? ORDER BY id DESC LIMIT 1',
        [tokenId]
      )
      .catch(() => null);
    if (byToken) return byToken;
  }
  if (nachTxnId) {
    const byTxn = await db
      .select(
        TABLES.MANDATE_REGISTRATIONS,
        '*',
        'nach_txn_id = ? OR mandate_request_id = ? ORDER BY id DESC LIMIT 1',
        [String(nachTxnId), String(nachTxnId)]
      )
      .catch(() => null);
    if (byTxn) return byTxn;
  }
  if (Number.isFinite(applicationId) && applicationId > 0) {
    const byApp = await mandateService.getMandateByApplication(applicationId);
    if (byApp) return byApp;
    const byAppSql = await db
      .select(
        TABLES.MANDATE_REGISTRATIONS,
        '*',
        "loan_application_id = ? AND provider = 'razorpay' ORDER BY id DESC LIMIT 1",
        [applicationId]
      )
      .catch(() => null);
    if (byAppSql) return byAppSql;
  }
  if (customerId) {
    // Prefer open registrations so a new token does not attach to an old closed row.
    const pending = await db
      .select(
        TABLES.MANDATE_REGISTRATIONS,
        '*',
        "razorpay_customer_id = ? AND provider = 'razorpay' AND status IN ('initiated','pending','created','processing') ORDER BY id DESC LIMIT 1",
        [customerId]
      )
      .catch(() => null);
    if (pending) return pending;
    return db
      .select(
        TABLES.MANDATE_REGISTRATIONS,
        '*',
        "razorpay_customer_id = ? AND provider = 'razorpay' ORDER BY id DESC LIMIT 1",
        [customerId]
      )
      .catch(() => null);
  }
  return null;
}

async function confirmPayment(transaction, gatewayResponse) {
  let paidAmount = 0;
  let utrNumber = '';
  let paymentDate = undefined;
  let isSuccess = false;

  // Support EasyCollect response structure
  if (gatewayResponse?.data && typeof gatewayResponse.data.payment_made !== 'undefined') {
    const ecData = gatewayResponse.data;
    isSuccess = Number(ecData.payment_made) > 0 || String(ecData.state).toLowerCase() === 'paid';
    if (!isSuccess) throw new Error('Easebuzz EasyCollect has not confirmed payment success.');
    paidAmount = Number(ecData.amount || transaction.amount);
    utrNumber = ecData.offline_payment_id || ecData.merchant_txn || transaction.merchant_txnid;
    paymentDate = ecData.quick_pay_transaction_date || undefined;
  } else {
    // Standard Easebuzz Hosted Gateway response structure
    const details = Array.isArray(gatewayResponse?.msg) ? gatewayResponse.msg[0] : gatewayResponse?.msg;
    if (!gatewayResponse?.status || !details || String(details.status).toLowerCase() !== 'success') {
      throw new Error('Easebuzz has not confirmed payment success.');
    }
    if (String(details.txnid) !== String(transaction.merchant_txnid)) {
      throw new Error('Easebuzz transaction ID does not match.');
    }
    isSuccess = true;
    paidAmount = Number(details.amount || transaction.amount);
    utrNumber = details.bank_ref_num || details.easepayid || transaction.merchant_txnid;
    paymentDate = details.addedon || undefined;
  }

  if (transaction.status === 'success') return;

  // Reconcile gateway amount against the amount initiated on our side
  const initiatedAmount = Number(transaction.amount);
  if (!Number.isFinite(paidAmount) || !Number.isFinite(initiatedAmount) || !amountsMatch(paidAmount, initiatedAmount)) {
    console.error(
      `[Payment] Amount mismatch txn=${transaction.merchant_txnid} gateway=${paidAmount} initiated=${initiatedAmount}`
    );
    throw new Error('Gateway paid amount does not match initiated transaction amount.');
  }

  const repayment = transaction.repayment_id
    ? await db.select(TABLES.REPAYMENTS, '*', 'id = ?', [transaction.repayment_id])
    : null;

  // Compute penalty if repayment was overdue
  let penaltyToRecord = undefined;
  if (repayment) {
    const isOverdue = repayment.status === 'overdue' || (repayment.due_date && moment(repayment.due_date).isBefore(moment(), 'day'));
    if (isOverdue) {
      const storedPenalty = parseFloat(repayment.penalty_component || 0);
      const daysOverdue = repayment.due_date ? Math.max(0, moment().startOf('day').diff(moment(repayment.due_date).startOf('day'), 'days')) : 0;
      const realtimePenalty = Math.round(Number(repayment.amount) * (PENAL_INTEREST_RATE || 0.002) * daysOverdue * 100) / 100;
      penaltyToRecord = Math.max(storedPenalty, realtimePenalty);
    }
  }

  const expectedTotal = repayment ? Number(repayment.amount) + (penaltyToRecord || 0) : paidAmount;
  const isPart = transaction.txn_type === 'part_payment' || (repayment && paidAmount < expectedTotal - 0.01);

  if (isPart) {
    // Record in tbl_part_payments, allocate FIFO to pending EMIs, and post balanced ledger entry
    await partPaymentService.recordPartPayment(transaction.loan_application_id, null, {
      amount: paidAmount,
      paymentDate: paymentDate || getDbTimestamp().slice(0, 10),
      paymentMode: 'easebuzz_easycollect',
      referenceNo: utrNumber,
      remarks: `Online part payment via Easebuzz EasyCollect (Txn: ${transaction.merchant_txnid})`,
    });
  } else if (transaction.repayment_id) {
    // Full instalment payment including any overdue late fine
    await verifyRepaymentPaid(transaction.repayment_id, null, {
      paymentMode: 'easebuzz_easycollect',
      utrNumber,
      paymentDate,
      penaltyAmount: penaltyToRecord,
    });
  }

  await db.update(TABLES.PAYMENT_TRANSACTIONS, {
    status: 'success',
    bank_ref_num: utrNumber,
    payment_mode: transaction.payment_mode || 'easycollect_link',
    response_payload: toJson(gatewayResponse),
  }, 'id = ?', [transaction.id]);

  // Real-time socket emission & cache invalidation
  try {
    if (transaction.user_id) {
      await clearCache(transaction.user_id);
      socket.sendToUser(transaction.user_id, 'repayment:updated', {
        loanId: transaction.loan_application_id,
        repaymentId: transaction.repayment_id,
        amount: paidAmount,
        isPartPayment: isPart,
      });
    }
    if (transaction.loan_application_id) {
      socket.sendToApplication(transaction.loan_application_id, 'application:updated', {
        loanId: transaction.loan_application_id,
        status: 'payment_received',
        amount: paidAmount,
      });
    }
    socket.sendToAdmins('payment:received', {
      loanId: transaction.loan_application_id,
      repaymentId: transaction.repayment_id,
      amount: paidAmount,
      isPartPayment: isPart,
      utrNumber,
    });
    await clearCache('analytics_shared');
  } catch (socketErr) {
    console.error('[EasebuzzConfirmPayment] Realtime notify error:', socketErr.message);
  }
}

function isPublicRepaymentTxn(transaction) {
  if (!transaction) return false;
  if (String(transaction.merchant_txnid || '').startsWith('IRP')) return true;
  try {
    const payload =
      typeof transaction.response_payload === 'string'
        ? JSON.parse(transaction.response_payload)
        : transaction.response_payload;
    return payload?.source === 'public_repayment';
  } catch {
    return false;
  }
}

exports.easebuzzPaymentCallback = async (req, res) => {
  const payload = { ...(req.query || {}), ...(req.body || {}) };
  const txnid = String(payload.txnid || payload.merchant_txn || '');
  let transaction = null;
  try {
    transaction = txnid && await db.select(TABLES.PAYMENT_TRANSACTIONS, '*', 'merchant_txnid = ?', [txnid]);
    const hashValid = easebuzzPaymentService.verifyResponseHash(payload) || easebuzzEasyCollectService.verifyResponseHash(payload);
    if (!transaction) throw new Error('Easebuzz transaction not found.');
    if (!hashValid && config.nodeEnv === 'production') throw new Error('Easebuzz response signature could not be verified.');

    if (transaction.status !== 'success') {
      await db.update(TABLES.PAYMENT_TRANSACTIONS, { status: 'verifying', webhook_payload: toJson(payload) }, 'id = ?', [transaction.id]);
      let verified;
      if (transaction.payment_mode === 'easycollect_link') {
        try {
          verified = await easebuzzEasyCollectService.getPaymentLinkStatus(txnid);
        } catch {
          verified = await easebuzzPaymentService.retrieveTransaction(txnid);
        }
      } else {
        verified = await easebuzzPaymentService.retrieveTransaction(txnid);
      }
      await confirmPayment(transaction, verified);
    }
    return res.redirect(
      frontendRedirect('/repayment', { payment: 'success', txnid, status: 'success' }, transaction)
    );
  } catch (error) {
    console.error('[EasebuzzPaymentCallback]', error.message);
    if (txnid) {
      transaction =
        transaction ||
        (await db.select(TABLES.PAYMENT_TRANSACTIONS, '*', 'merchant_txnid = ?', [txnid]).catch(() => null));
      if (transaction) await db.update(TABLES.PAYMENT_TRANSACTIONS, { status: 'verification_failed', error_message: error.message }, 'id = ?', [transaction.id]).catch(() => {});
    }
    return res.redirect(
      frontendRedirect('/repayment', { payment: 'failed', txnid, status: 'failed' }, transaction)
    );
  }
};

function frontendRedirect(path, query = {}, transaction = null) {
  const websiteBase = String(
    process.env.WEBSITE_URL || process.env.FRONTEND_WEBSITE_URL || ''
  )
    .split(',')[0]
    .trim()
    .replace(/\/$/, '');
  const appBase = (
    config.easebuzzFrontendReturnUrl ||
    process.env.FRONTEND_URL ||
    'http://localhost:5173'
  )
    .split(',')[0]
    .trim()
    .replace(/\/$/, '');
  const base =
    isPublicRepaymentTxn(transaction) && websiteBase ? websiteBase : appBase;
  const qs = new URLSearchParams(query).toString();
  return `${base}${path}${qs ? `?${qs}` : ''}`;
}

/** Easebuzz callbacks only trigger a server-side status check; callback fields never mark a mandate successful. */
exports.easebuzzAutoCollectWebhook = async (req, res) => {
  const isBrowserReturn = String(req.method).toUpperCase() === 'GET';
  let transactionId = '';
  try {
    const payload = { ...(req.query || {}), ...(req.body || {}) };
    transactionId = String(
      payload.merchant_transaction_id || payload.transaction_id || payload.txnid ||
      payload.merchant_request_number || payload.mandate_request_id || payload.umrn || payload.UMRN || ''
    ).trim();
    const mandate = transactionId
      ? await db.select(
        TABLES.MANDATE_REGISTRATIONS,
        '*',
        'nach_txn_id = ? OR mandate_request_id = ? OR umrn = ? OR easebuzz_mandate_id = ? ORDER BY id DESC LIMIT 1',
        [transactionId, transactionId, transactionId, transactionId]
      )
      : null;
    if (!mandate) {
      const message = `No local mandate matched Easebuzz callback ${transactionId || '(missing transaction id)'}`;
      console.warn('[EasebuzzAutoCollectWebhook]', message);
      if (isBrowserReturn) return res.redirect(303, frontendRedirect('/dashboard', { mandate: 'pending' }));
      return res.status(503).json({ status: 0, message: 'Mandate is not available for reconciliation yet.' });
    }

    const result = await mandateService.refreshMandateStatus(mandate.loan_application_id);
    if (isBrowserReturn) {
      const status = result?.status === 'registered' ? 'success' : result?.status === 'failed' ? 'failed' : 'pending';
      return res.redirect(303, frontendRedirect('/dashboard', { mandate: status }));
    }
    return res.status(200).json({ status: 1, message: 'Mandate status verified with Easebuzz.', result: { status: result?.status || 'pending' } });
  } catch (error) {
    console.error('[EasebuzzAutoCollectWebhook]', transactionId || '(no transaction id)', error.message);
    if (isBrowserReturn) {
      return res.redirect(frontendRedirect('/dashboard', { mandate: 'pending' }));
    }
    // A non-2xx response allows providers that retry failed callbacks to redeliver the signal.
    return res.status(503).json({ status: 0, message: 'Mandate status verification failed; reconciliation is scheduled.' });
  }
};

/** Submit or redirect to Easebuzz hosted checkout / eNACH bank authorization portal. */
exports.easebuzzMandateRedirect = async (req, res) => {
  try {
    const id = String(req.params.transactionId || '').trim();
    let mandate = await db.select(
      TABLES.MANDATE_REGISTRATIONS,
      '*',
      'nach_txn_id = ? OR mandate_request_id = ?',
      [id, id]
    );

    // After access-key refresh we rewrite nach_txn_id; old SMS/dashboard links still hit
    // the previous txn id. Recover by app id embedded in IR{appId}{timestamp}.
    if (!mandate) {
      const appMatch = id.match(/^IR(\d+)/i);
      const appIdFromTxn = appMatch ? Number(appMatch[1]) : null;
      if (appIdFromTxn) {
        mandate = await db.select(
          TABLES.MANDATE_REGISTRATIONS,
          '*',
          `loan_application_id = ? AND LOWER(COALESCE(status, '')) NOT IN ('registered', 'failed', 'cancelled')
           ORDER BY id DESC LIMIT 1`,
          [appIdFromTxn]
        );
        if (mandate) {
          console.warn(
            `[EasebuzzMandateRedirect] Stale txn ${id} → recovered mandate id=${mandate.id} for app ${appIdFromTxn}`
          );
        }
      }
    }

    if (!mandate) {
      console.warn(`[EasebuzzMandateRedirect] Mandate not found for txn: ${id}`);
      return res.redirect(frontendRedirect('/dashboard', { mandate: 'not_found' }));
    }

    if (mandate.status === 'registered') {
      return res.redirect(frontendRedirect('/dashboard', { mandate: 'success' }));
    }

    let accessKey = mandate.access_key;
    let form = null;
    if (mandate.mandate_form) {
      try {
        form = typeof mandate.mandate_form === 'string' ? JSON.parse(mandate.mandate_form) : mandate.mandate_form;
        if (!accessKey) accessKey = form?.fields?.access_key || form?.access_key;
      } catch (e) {
        console.warn('[EasebuzzMandateRedirect] Failed to parse mandate_form:', e.message);
      }
    }

    if (!accessKey && mandate.provider_response) {
      try {
        const p = typeof mandate.provider_response === 'string' ? JSON.parse(mandate.provider_response) : mandate.provider_response;
        accessKey =
          p?.accessResponse?.access_key ||
          p?.accessResponse?.data?.access_key ||
          (typeof p?.accessResponse?.data === 'string' ? p?.accessResponse?.data : null);
      } catch (e) {
        console.warn('[EasebuzzMandateRedirect] Failed to parse provider_response:', e.message);
      }
    }

    const isMock = Boolean(
      config.easebuzzAutoCollectMockMode ||
      (accessKey && String(accessKey).startsWith('MOCK-')) ||
      String(id).startsWith('MOCK')
    );

    if (isMock) {
      console.log(`[EasebuzzMandateRedirect] Mock mandate detected for ${id}. Completing mock mandate.`);
      try {
        const mandateService = require('../../kyc/services/mandateService');
        await mandateService.handleMandateCompletion(mandate.nach_txn_id || id, {
          status: 'active',
          umrn: `MOCKUMRN${Date.now()}`,
          nachId: mandate.nach_txn_id || id,
          authType: 'Electronic',
        });
      } catch (mockErr) {
        console.error('[EasebuzzMandateRedirect] Mock completion error:', mockErr.message);
      }
      return res.redirect(frontendRedirect('/dashboard', { mandate: 'success' }));
    }

    // Easebuzz access keys expire after 15 minutes and require request_type: "SEAMLESS" for eNACH form submit.
    // If the access key is older than 10 minutes or was not generated as SEAMLESS, request a fresh SEAMLESS key.
    const isSeamless = String(mandate.provider_response || '').includes('SEAMLESS');
    const shouldRefreshKey =
      !accessKey ||
      !isSeamless ||
      !mandate.created_at ||
      moment().diff(moment(mandate.created_at), 'minutes') >= 10;

    if (shouldRefreshKey && mandate.loan_application_id) {
      try {
        console.log(`[EasebuzzMandateRedirect] Generating fresh SEAMLESS Easebuzz access key for txn ${id}...`);
        const user = await db.select(TABLES.USERS, '*', 'id = ?', [mandate.user_id]);
        const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [mandate.user_id]);
        const application = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [mandate.loan_application_id]);
        const cleanPhone = String(user?.mobile || profile?.mobile || '').replace(/\D/g, '').slice(-10);
        const email = profile?.personal_email || user?.email || '';

        if (cleanPhone.length === 10 && email) {
          const freshTxnId = `IR${mandate.loan_application_id}${Date.now()}`.slice(0, 40);
          const startDate = mandate.start_date || moment().add(1, 'day').format('YYYY-MM-DD');
          const endDate = mandate.end_date || moment().add(30, 'years').format('YYYY-MM-DD');
          const firstRepayment = await db.select(
            TABLES.REPAYMENTS,
            'id, amount',
            'loan_application_id = ? ORDER BY due_date ASC, id ASC LIMIT 1',
            [mandate.loan_application_id]
          );
          // Fresh initiation refresh uses 3× regular EMI; keep stored ceiling only if already set from prior initiate.
          const storedMax = parseFloat(mandate.mandate_amount);
          const amount =
            Number.isFinite(storedMax) && storedMax > 0
              ? Math.max(1, Math.ceil(storedMax))
              : resolveMandateMaxAmount(application, firstRepayment);

          const accessResponse = await easebuzzAutoCollectService.generateAccessKey({
            transactionId: freshTxnId,
            amount,
            email,
            phone: cleanPhone,
            startDate,
            endDate,
            requestType: 'SEAMLESS',
          });

          const freshAccessKey = accessResponse?.access_key || accessResponse?.data?.access_key;
          if (freshAccessKey) {
            accessKey = freshAccessKey;
            const apiBase = String(process.env.API_PUBLIC_URL || config.apiPublicUrl || '')
              .replace(/\/$/, '');
            const freshAuthUrl = apiBase
              ? `${apiBase}/api/v1/payment/easebuzz/autocollect/redirect/${encodeURIComponent(freshTxnId)}`
              : null;
            // Keep authorization_url aligned with new nach_txn_id so old customer links
            // and dashboard Continue still resolve (otherwise → not_found bounce).
            const refreshFields = {
              access_key: freshAccessKey,
              nach_txn_id: freshTxnId,
              mandate_request_id: freshTxnId,
              mandate_amount: amount,
              provider_response: JSON.stringify({ accessResponse, request_type: 'SEAMLESS' }),
              created_at: getDbTimestamp(),
            };
            if (freshAuthUrl) refreshFields.authorization_url = freshAuthUrl;
            await db.update(TABLES.MANDATE_REGISTRATIONS, refreshFields, 'id = ?', [mandate.id]);
            console.log(`[EasebuzzMandateRedirect] Generated fresh SEAMLESS access key for app ${mandate.loan_application_id}: ${freshAccessKey}`);
          } else {
            console.warn('[EasebuzzMandateRedirect] Easebuzz did not return an access_key:', JSON.stringify(accessResponse || {}));
          }
        } else {
          console.warn(`[EasebuzzMandateRedirect] Missing customer phone (${cleanPhone}) or email (${email}) for app ${mandate.loan_application_id}`);
        }
      } catch (refreshErr) {
        console.error('[EasebuzzMandateRedirect] Could not generate fresh access key:', refreshErr.response?.status, JSON.stringify(refreshErr.response?.data || refreshErr.message));
      }
    }

    // Always rebuild form fresh if disbursal bank details exist to guarantee valid AES-256-CBC encryption and hash
    if (accessKey && mandate.user_id) {
      try {
        const bankDetails =
          (await db.select(
            TABLES.DISBURSAL_BANK_DETAILS,
            '*',
            'user_id = ? AND is_primary = 1',
            [mandate.user_id]
          )) ||
          (await db.select(
            TABLES.DISBURSAL_BANK_DETAILS,
            '*',
            'user_id = ? ORDER BY id DESC LIMIT 1',
            [mandate.user_id]
          ));

        if (bankDetails?.account_number && bankDetails?.ifsc_code) {
          const user = await db.select(TABLES.USERS, '*', 'id = ?', [mandate.user_id]);
          const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [mandate.user_id]);
          const customerName =
            profile?.full_name ||
            user?.full_name ||
            bankDetails.account_holder_name ||
            'Customer';

          form = easebuzzAutoCollectService.buildMandateForm({
            accessKey,
            accountNumber: bankDetails.account_number,
            accountType: bankDetails.account_type || 'savings',
            accountHolderName: customerName,
            ifsc: bankDetails.ifsc_code,
          });

          await db.update(
            TABLES.MANDATE_REGISTRATIONS,
            { mandate_form: JSON.stringify(form) },
            'id = ?',
            [mandate.id]
          );
          console.log(`[EasebuzzMandateRedirect] Freshly rebuilt mandate form with valid encryption for txn ${id}`);
        }
      } catch (rebuildErr) {
        console.warn('[EasebuzzMandateRedirect] Could not rebuild mandate form:', rebuildErr.message);
      }
    }

    // Render browser auto-submitting HTML form to Easebuzz eNACH portal
    if (form) {
      console.log(`[EasebuzzMandateRedirect] Rendering auto-submitting mandate form for txn: ${id}`);
      const autoSubmitHtml = easebuzzAutoCollectService.renderMandateAutoSubmitForm(form);
      return res
        .set('Cache-Control', 'no-store, no-cache, must-revalidate, private')
        .set(
          'Content-Security-Policy',
          "default-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; form-action 'self' https://api.easebuzz.in https://*.easebuzz.in https://pay.easebuzz.in https://testpay.easebuzz.in;"
        )
        .type('html')
        .send(autoSubmitHtml);
    }

    if (accessKey) {
      const payBase = (
        config.easebuzzPaymentBaseUrl ||
        (config.easebuzzEnv === 'PROD' || config.nodeEnv === 'production'
          ? 'https://pay.easebuzz.in'
          : 'https://testpay.easebuzz.in')
      ).replace(/\/$/, '');
      const checkoutUrl = `${payBase}/pay/${encodeURIComponent(accessKey)}`;
      console.log(`[EasebuzzMandateRedirect] Redirecting ${id} to Easebuzz checkout: ${checkoutUrl}`);
      return res.redirect(302, checkoutUrl);
    }

    return res.status(404).send('Mandate authorization details are unavailable. Please contact support.');
  } catch (error) {
    console.error('[EasebuzzMandateRedirect]', error.message);
    return res.status(500).send('Unable to start eNACH authorization. Please retry from your account.');
  }
};

exports.initiateRepaymentPayment = async (req, res) => {
  try {
    const useRazorpay = Boolean(config.razorpayPgEnabled);
    const useEasebuzz = Boolean(config.easebuzzPaymentEnabled) && !useRazorpay;
    if (!useRazorpay && !useEasebuzz) {
      return errorResponse(res, 'Online payment is not enabled.', 503);
    }
    if (useRazorpay) {
      try {
        razorpayPaymentService.assertReady();
      } catch (cfgErr) {
        return errorResponse(res, cfgErr.message || 'Razorpay is not configured.', 503);
      }
    }

    const userId = req.user?.id || req.user?.userId;
    const applicationId = Number(req.params.applicationId);
    const repaymentId = Number(req.body?.repaymentId);
    const mode = req.body?.mode || 'full';
    const isPartPayment = mode === 'part';

    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
    if (!application || Number(application.user_id) !== Number(userId)) return errorResponse(res, 'Loan not found.', 404);

    const repayment = await db.select(TABLES.REPAYMENTS, '*', 'id = ? AND loan_application_id = ?', [repaymentId, applicationId]);
    if (!repayment || !['pending', 'overdue'].includes(String(repayment.status).toLowerCase())) {
      return errorResponse(res, 'This repayment is no longer available for payment.', 409);
    }

    const isOverdue = repayment.status === 'overdue' || (repayment.due_date && moment(repayment.due_date).isBefore(moment(), 'day'));
    const storedPenalty = parseFloat(repayment.penalty_component || 0);
    const daysOverdue = isOverdue && repayment.due_date ? Math.max(0, moment().startOf('day').diff(moment(repayment.due_date).startOf('day'), 'days')) : 0;
    const realtimePenalty = isOverdue ? Math.round(Number(repayment.amount) * (PENAL_INTEREST_RATE || 0.002) * daysOverdue * 100) / 100 : 0;
    const penaltyAmount = Math.max(storedPenalty, realtimePenalty);

    const paidSoFar = await partPaymentService.getPartialCreditForRepayment(repayment);

    const baseAmount = Number(repayment.amount);
    const fullPayableWithPenalty = Math.max(0, Math.round((baseAmount + penaltyAmount - paidSoFar) * 100) / 100);

    let payAmount = fullPayableWithPenalty;
    if (isPartPayment) {
      const customAmount = Number(req.body?.amount);
      if (!Number.isFinite(customAmount) || customAmount <= 0) {
        return errorResponse(res, 'Please enter a valid part payment amount.', 400);
      }
      if (customAmount > fullPayableWithPenalty) {
        return errorResponse(res, `Part payment cannot exceed outstanding instalment balance of ₹${fullPayableWithPenalty.toLocaleString('en-IN')}`, 400);
      }
      payAmount = customAmount;
    }

    if (!Number.isFinite(payAmount) || payAmount <= 0 || Math.round(payAmount * 100) !== payAmount * 100) {
      return errorResponse(res, 'Repayment amount is invalid.', 400);
    }

    // Block parallel gateway while an eNACH presentment is pending bank confirmation
    try {
      const { hasOpenEbdrPresentment } = require('../../kyc/services/enachEligibilityService');
      if (hasOpenEbdrPresentment(repayment)) {
        return errorResponse(
          res,
          'An eNACH auto-debit is already pending bank confirmation for this EMI. ' +
            'Please wait for settlement before starting another payment to avoid duplicate debit.',
          409
        );
      }
    } catch (_) {}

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
      if (activeCheckout?.status === 'initiated' && amountsMatch(activeCheckout.amount, payAmount) && activeCheckout.razorpay_order_id) {
        return successResponse(res, 'Existing Razorpay checkout', {
          orderId: activeCheckout.razorpay_order_id,
          amount: Math.round(Number(payAmount) * 100),
          currency: 'INR',
          keyId: config.razorpayKeyId,
          txnid: activeCheckout.merchant_txnid,
          receipt: activeCheckout.merchant_txnid,
          provider: 'razorpay',
        });
      }
      if (activeCheckout) {
        return errorResponse(res, 'A payment attempt is already being prepared. Please retry in a moment.', 409);
      }

      const customer = await db.select(TABLES.USERS, 'email, mobile', 'id = ?', [userId]);
      const profile = await db.select(TABLES.USER_PROFILES, 'personal_email, mobile, full_name', 'user_id = ?', [userId]);
      const email = customer?.email || profile?.personal_email || req.user?.email || '';
      const phone = customer?.mobile || profile?.mobile;
      if (!phone) return errorResponse(res, 'Customer phone number is missing.', 400);
      const fullName = profile?.full_name || 'Customer';
      const txnid = `IR${Date.now()}${crypto.randomBytes(4).toString('hex')}`.slice(0, 32);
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
      });

      try {
        const order = await razorpayPaymentService.createOrder({
          amountPaise,
          receipt: txnid,
          notes: {
            application_id: String(applicationId),
            repayment_id: String(repaymentId),
            mode: isPartPayment ? 'part' : 'full',
          },
          paymentCapture: 1,
        });

        await db.update(
          TABLES.PAYMENT_TRANSACTIONS,
          {
            status: 'initiated',
            razorpay_order_id: order.id,
            response_payload: toJson(order),
            updated_at: getDbTimestamp(),
          },
          'id = ?',
          [inserted.insertId]
        );

        return successResponse(res, 'Razorpay checkout created', {
          orderId: order.id,
          amount: amountPaise,
          currency: 'INR',
          keyId: config.razorpayKeyId,
          txnid,
          receipt: txnid,
          provider: 'razorpay',
          prefill: {
            name: fullName.slice(0, 60),
            email,
            contact: String(phone).replace(/\D/g, '').slice(-10),
          },
          penaltyAmount,
          daysOverdue,
          isOverdue,
        });
      } catch (error) {
        await db.update(
          TABLES.PAYMENT_TRANSACTIONS,
          { status: 'initiation_failed', error_message: error.message },
          'id = ?',
          [inserted.insertId]
        );
        if (error.statusCode === 503) return errorResponse(res, error.message, 503);
        throw error;
      }
    }

    if (!useEasebuzz) {
      return errorResponse(res, 'Easebuzz online payment is not enabled.', 503);
    }

    // Reuse recent active checkout if matching
    if (activeCheckout?.status === 'initiated' && amountsMatch(activeCheckout.amount, payAmount)) {
      let existingUrl = null;
      try {
        const resp = typeof activeCheckout.response_payload === 'string'
          ? JSON.parse(activeCheckout.response_payload)
          : activeCheckout.response_payload;
        existingUrl = resp?.data?.payment_url || resp?.paymentUrl;
      } catch {}
      if (!existingUrl && activeCheckout.easebuzz_id) {
        const base = (config.easebuzzPaymentBaseUrl || (config.nodeEnv === 'production' ? 'https://pay.easebuzz.in' : 'https://testpay.easebuzz.in')).replace(/\/$/, '');
        existingUrl = `${base}/pay/${encodeURIComponent(activeCheckout.easebuzz_id)}`;
      }
      if (existingUrl) {
        return successResponse(res, 'Existing Easebuzz checkout', {
          paymentUrl: existingUrl,
          txnid: activeCheckout.merchant_txnid,
        });
      }
    }
    if (activeCheckout) {
      return errorResponse(res, 'A payment attempt is already being prepared. Please retry in a moment.', 409);
    }

    const customer = await db.select(TABLES.USERS, 'email, mobile', 'id = ?', [userId]);
    const profile = await db.select(TABLES.USER_PROFILES, 'personal_email, mobile, full_name', 'user_id = ?', [userId]);
    const email = customer?.email || profile?.personal_email || req.user?.email || 'customer@immediatesalary.com';
    const phone = customer?.mobile || profile?.mobile;
    if (!phone) return errorResponse(res, 'Customer phone number is missing.', 400);

    const txnid = `IR${Date.now()}${crypto.randomBytes(4).toString('hex')}`.slice(0, 32);
    const fullName = profile?.full_name || 'Customer';
    const callbackUrl = `${String(process.env.API_PUBLIC_URL || '').replace(/\/$/, '')}/api/v1/payment/easebuzz/payment/callback`;

    const useEasyCollect = config.easebuzzUseEasycollectForRepayments;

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
    });

    try {
      if (useEasyCollect) {
        const fineNote = isOverdue && penaltyAmount > 0
          ? ` (Includes ₹${penaltyAmount} overdue fine for ${daysOverdue}d)`
          : '';
        const paymentMsg = `EMI repayment for Loan #${applicationId} (Instalment #${repayment.emi_number || repaymentId})${fineNote}`;

        const linkResult = await easebuzzEasyCollectService.createPaymentLink({
          merchant_txn: txnid,
          name: fullName.slice(0, 60),
          phone: String(phone).replace(/\D/g, '').slice(-10),
          email,
          amount: payAmount,
          message: paymentMsg,
          udf1: String(applicationId),
          udf2: String(repaymentId),
          udf3: isPartPayment ? 'part' : 'full',
          udf4: String(penaltyAmount || 0),
          udf5: String(daysOverdue || 0),
          accept_partial_payment: isPartPayment || Boolean(req.body?.accept_partial_payment),
          channels: ['sms', 'whatsapp'],
        });

        const paymentUrl = linkResult.data.payment_url;
        await db.update(TABLES.PAYMENT_TRANSACTIONS, {
          status: 'initiated',
          easebuzz_id: String(linkResult.data.id || ''),
          response_payload: toJson(linkResult),
        }, 'id = ?', [inserted.insertId]);

        return successResponse(res, 'Easebuzz EasyCollect link created', {
          paymentUrl,
          txnid,
          linkId: linkResult.data.id,
          penaltyAmount,
          daysOverdue,
          isOverdue,
        });
      } else {
        const fineNote = isOverdue && penaltyAmount > 0
          ? ` (Includes ₹${penaltyAmount} overdue fine for ${daysOverdue}d)`
          : '';
        const checkout = await easebuzzPaymentService.initiatePayment({
          txnid,
          amount: payAmount,
          productinfo: `Loan repayment ${repayment.emi_number || repaymentId}${fineNote}`,
          firstname: fullName.slice(0, 60),
          phone: String(phone).replace(/\D/g, '').slice(-10),
          email,
          surl: callbackUrl,
          furl: callbackUrl,
          udf1: String(applicationId),
          udf2: String(repaymentId),
          udf3: isPartPayment ? 'part' : 'full',
          udf4: String(penaltyAmount || 0),
          udf5: String(daysOverdue || 0),
        });

        await db.update(TABLES.PAYMENT_TRANSACTIONS, {
          status: 'initiated',
          easebuzz_id: checkout.accessKey,
          response_payload: toJson(checkout),
        }, 'id = ?', [inserted.insertId]);

        return successResponse(res, 'Easebuzz checkout created', {
          paymentUrl: checkout.paymentUrl,
          txnid,
        });
      }
    } catch (error) {
      await db.update(TABLES.PAYMENT_TRANSACTIONS, {
        status: 'initiation_failed',
        error_message: error.message,
      }, 'id = ?', [inserted.insertId]);
      throw error;
    }
  } catch (error) {
    console.error('[EasebuzzInitiatePayment]', error.message);
    return serverError(res, error);
  }
};

exports.getTransactionStatus = async (req, res) => {
  try {
    const { txnid } = req.params;
    const userId = req.user?.id || req.user?.userId;
    const local = await db.select(TABLES.PAYMENT_TRANSACTIONS, '*', 'merchant_txnid = ? AND user_id = ?', [txnid, userId]);
    return successResponse(res, 'Transaction status', { local, remote: null, provider: 'easebuzz' });
  } catch (error) {
    return serverError(res, error);
  }
};

/**
 * Check live status of an EasyCollect payment link directly with Easebuzz.
 */
exports.getEasycollectLinkStatus = async (req, res) => {
  try {
    const { txnid } = req.params;
    const userId = req.user?.id || req.user?.userId;
    const transaction = await db.select(TABLES.PAYMENT_TRANSACTIONS, '*', 'merchant_txnid = ?', [txnid]);
    if (!transaction) return errorResponse(res, 'Transaction not found', 404);
    if (userId && Number(transaction.user_id) !== Number(userId)) {
      return errorResponse(res, 'Unauthorized', 403);
    }

    const remote = await easebuzzEasyCollectService.getPaymentLinkStatus(txnid);
    const data = remote?.data || {};
    const isPaid = Number(data.payment_made) > 0 || String(data.state).toLowerCase() === 'paid';

    if (isPaid && transaction.status !== 'success') {
      await confirmPayment(transaction, remote);
    }

    return successResponse(res, 'EasyCollect link status', {
      local: transaction,
      remote: data,
      isPaid,
    });
  } catch (error) {
    console.error('[GetEasycollectLinkStatus]', error.message);
    return serverError(res, error);
  }
};

/**
 * Admin / Collection agent: Generate and send an EasyCollect link to customer
 * with SMS/WhatsApp triggers, custom amount, min/max range, or partial payment.
 */
exports.createAdminCollectionLink = async (req, res) => {
  try {
    const {
      applicationId,
      repaymentId,
      amount,
      min_amount,
      max_amount,
      accept_partial_payment,
      channels = ['sms', 'whatsapp'],
      message,
      expiry_date,
    } = req.body;

    if (!applicationId) return errorResponse(res, 'applicationId is required', 400);

    const application = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
    if (!application) return errorResponse(res, 'Loan application not found', 404);

    if (repaymentId) {
      try {
        const { hasOpenEbdrPresentment } = require('../../kyc/services/enachEligibilityService');
        const repaymentCheck = await db.select(TABLES.REPAYMENTS, '*', 'id = ? AND loan_application_id = ?', [
          repaymentId,
          applicationId,
        ]);
        if (repaymentCheck && hasOpenEbdrPresentment(repaymentCheck)) {
          return errorResponse(
            res,
            'An eNACH auto-debit is already pending bank confirmation for this EMI. ' +
              'Avoid sending another payment link until bank settlement completes.',
            409
          );
        }
      } catch (_) {}
    }

    const customer = await db.select(TABLES.USERS, 'email, mobile', 'id = ?', [application.user_id]);
    const profile = await db.select(TABLES.USER_PROFILES, 'personal_email, mobile, full_name', 'user_id = ?', [application.user_id]);
    const email = profile?.personal_email || customer?.email || '';
    const phone = customer?.mobile || profile?.mobile || '';
    if (!phone) return errorResponse(res, 'Customer mobile number not found', 400);

    let finalAmount = amount;
    if (!finalAmount && repaymentId) {
      const repayment = await db.select(TABLES.REPAYMENTS, 'amount', 'id = ? AND loan_application_id = ?', [repaymentId, applicationId]);
      if (repayment?.amount) finalAmount = repayment.amount;
    }
    if (!finalAmount && !min_amount) {
      return errorResponse(res, 'Payment amount or min_amount is required', 400);
    }

    const txnid = `EC${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 32);
    const fullName = profile?.full_name || 'Customer';

    if (config.razorpayPgEnabled) {
      try {
        razorpayPaymentService.assertReady();
      } catch (cfgErr) {
        return errorResponse(res, cfgErr.message || 'Razorpay is not configured.', 503);
      }

      const payAmount = Number(finalAmount || min_amount || 0);
      if (!Number.isFinite(payAmount) || payAmount <= 0) {
        return errorResponse(res, 'Payment amount is required for Razorpay payment links.', 400);
      }

      const inserted = await db.insert(TABLES.PAYMENT_TRANSACTIONS, {
        provider: 'razorpay',
        txn_type: accept_partial_payment ? 'part_payment' : 'one_time',
        loan_application_id: applicationId,
        repayment_id: repaymentId || null,
        user_id: application.user_id,
        merchant_txnid: txnid,
        amount: payAmount.toFixed(2),
        status: 'initiating',
        payment_mode: 'razorpay_payment_link',
        request_payload: toJson(req.body),
      });

      try {
        const frontendBase = String(
          config.razorpayEnachFrontendReturnUrl || process.env.FRONTEND_URL || 'https://loan.immediatesalary.com'
        )
          .split(',')[0]
          .trim()
          .replace(/\/$/, '');
        const link = await razorpayPaymentService.createPaymentLink({
          amountPaise: Math.round(payAmount * 100),
          description: message || `Payment link for Loan #${applicationId}`,
          customer: {
            name: fullName.slice(0, 60),
            email,
            contact: String(phone).replace(/\D/g, '').slice(-10),
          },
          callbackUrl: `${frontendBase}/repayment?payment=return`,
          notes: {
            application_id: String(applicationId),
            repayment_id: repaymentId ? String(repaymentId) : '',
            merchant_txnid: txnid,
          },
          referenceId: txnid,
        });

        await db.update(
          TABLES.PAYMENT_TRANSACTIONS,
          {
            status: 'initiated',
            razorpay_payment_link_id: link.id || null,
            response_payload: toJson(link),
            updated_at: getDbTimestamp(),
          },
          'id = ?',
          [inserted.insertId]
        );

        if (repaymentId && link.id) {
          await db
            .update(TABLES.REPAYMENTS, { razorpay_payment_link_id: link.id }, 'id = ?', [repaymentId])
            .catch(() => {});
        }

        return successResponse(res, 'Razorpay payment link created', {
          paymentUrl: link.short_url,
          txnid,
          linkId: link.id,
          provider: 'razorpay',
          channels,
          phone,
        });
      } catch (error) {
        await db.update(
          TABLES.PAYMENT_TRANSACTIONS,
          { status: 'initiation_failed', error_message: error.message },
          'id = ?',
          [inserted.insertId]
        );
        if (error.statusCode === 503) return errorResponse(res, error.message, 503);
        throw error;
      }
    }

    const inserted = await db.insert(TABLES.PAYMENT_TRANSACTIONS, {
      provider: 'easebuzz',
      txn_type: accept_partial_payment ? 'part_payment' : 'one_time',
      loan_application_id: applicationId,
      repayment_id: repaymentId || null,
      user_id: application.user_id,
      merchant_txnid: txnid,
      amount: finalAmount ? Number(finalAmount).toFixed(2) : Number(min_amount || 0).toFixed(2),
      status: 'initiating',
      payment_mode: 'easycollect_link',
      request_payload: toJson(req.body),
    });

    const linkResult = await easebuzzEasyCollectService.createPaymentLink({
      merchant_txn: txnid,
      name: fullName.slice(0, 60),
      phone: String(phone).replace(/\D/g, '').slice(-10),
      email,
      amount: finalAmount,
      min_amount,
      max_amount,
      message: message || `Payment link for Loan #${applicationId}`,
      udf1: String(applicationId),
      udf2: repaymentId ? String(repaymentId) : '',
      udf3: 'admin_collection',
      expiry_date,
      accept_partial_payment: Boolean(accept_partial_payment),
      channels,
    });

    await db.update(TABLES.PAYMENT_TRANSACTIONS, {
      status: 'initiated',
      easebuzz_id: String(linkResult.data.id || ''),
      response_payload: toJson(linkResult),
    }, 'id = ?', [inserted.insertId]);

    return successResponse(res, 'EasyCollect link created and sent to customer', {
      paymentUrl: linkResult.data.payment_url,
      txnid,
      linkId: linkResult.data.id,
      channels,
      phone,
    });
  } catch (error) {
    console.error('[CreateAdminCollectionLink]', error.message);
    return serverError(res, error);
  }
};

/**
 * Client-side Checkout handler → verify signature + settle repayment.
 */
exports.verifyRazorpayPayment = async (req, res) => {
  try {
    try {
      razorpayPaymentService.assertReady();
    } catch (cfgErr) {
      return errorResponse(res, cfgErr.message || 'Razorpay is not configured.', 503);
    }

    const userId = req.user?.id || req.user?.userId;
    const {
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
      txnid,
    } = req.body || {};

    if (!orderId || !paymentId || !signature) {
      return errorResponse(res, 'orderId, paymentId and signature are required.', 400);
    }

    if (!razorpayPaymentService.verifyCheckoutSignature(orderId, paymentId, signature)) {
      return errorResponse(res, 'Invalid Razorpay payment signature.', 400);
    }

    const transaction = await db
      .select(
        TABLES.PAYMENT_TRANSACTIONS,
        '*',
        txnid ? 'merchant_txnid = ? AND user_id = ?' : 'razorpay_order_id = ? AND user_id = ?',
        txnid ? [txnid, userId] : [orderId, userId]
      )
      .catch(() =>
        db.select(TABLES.PAYMENT_TRANSACTIONS, '*', 'merchant_txnid = ? AND user_id = ?', [txnid || orderId, userId])
      );

    if (!transaction) return errorResponse(res, 'Payment transaction not found.', 404);

    const payment = await razorpayPaymentService.fetchPayment(paymentId);
    if (String(payment.order_id || '') !== String(orderId)) {
      return errorResponse(res, 'Payment does not belong to the expected order.', 400);
    }

    await confirmRazorpayPayment(transaction, payment);
    return successResponse(res, 'Payment verified', {
      txnid: transaction.merchant_txnid,
      paymentId,
      orderId,
      status: 'success',
    });
  } catch (error) {
    console.error('[VerifyRazorpayPayment]', error.message);
    return serverError(res, error);
  }
};

/**
 * Razorpay webhooks — token lifecycle + payment settlement.
 * Requires rawBody (express.json verify) for HMAC.
 */
exports.razorpayWebhook = async (req, res) => {
  try {
    const signature = req.get('X-Razorpay-Signature') || req.get('x-razorpay-signature') || '';
    const rawBody = req.rawBody;
    if (!razorpayClient.verifyWebhookSignature(rawBody, signature)) {
      console.warn('[RazorpayWebhook] Invalid signature');
      return res.status(400).json({ status: 0, message: 'Invalid signature' });
    }

    const event = req.body || {};
    const eventId = String(event.id || event.event_id || `${event.event}:${event.created_at || ''}`).slice(0, 150);
    const eventName = String(event.event || '').toLowerCase();
    const payload = event.payload || {};

    if (eventId) {
      const existing = await db
        .select(TABLES.PAYMENT_TRANSACTIONS, 'id', 'webhook_event_id = ?', [eventId])
        .catch(() => null);
      if (existing) {
        return res.status(200).json({ status: 1, message: 'already processed' });
      }
    }

    if (eventName.startsWith('token.') || eventName === 'payment.authorized') {
      const paymentEntity = payload.payment?.entity || payload.payment || {};
      let tokenEntity = payload.token?.entity || payload.token || paymentEntity.token || {};
      // Razorpay can deliver payment.authorized before token.confirmed. Resolve the
      // token from the payment immediately so the mandate UI does not wait for a
      // manual Sync or the background reconciliation interval.
      if (eventName === 'payment.authorized' && paymentEntity.id && !tokenEntity.id && !paymentEntity.token_id) {
        try {
          tokenEntity = await razorpayMandateService.fetchTokenByPayment(paymentEntity.id);
        } catch (error) {
          console.info('[RazorpayWebhook] Authorized payment token is not readable yet; reconciliation will retry:', error.message);
        }
      } else if (eventName === 'payment.authorized' && paymentEntity.token_id && !tokenEntity.id) {
        try {
          if (paymentEntity.customer_id) {
            tokenEntity = await razorpayMandateService.fetchToken(
              paymentEntity.token_id,
              paymentEntity.customer_id
            );
          } else {
            tokenEntity = { id: paymentEntity.token_id, customer_id: null };
          }
        } catch (_) {
          tokenEntity = { id: paymentEntity.token_id, customer_id: paymentEntity.customer_id };
        }
      }
      // Some deliveries put app/txn ids on payment/order notes instead of token.notes
      const paymentNotes =
        payload.payment?.entity?.notes ||
        payload.payment?.notes ||
        payload.order?.entity?.notes ||
        {};
      const mergedToken = {
        ...tokenEntity,
        notes: {
          ...(typeof paymentNotes === 'object' && paymentNotes ? paymentNotes : {}),
          ...(typeof tokenEntity.notes === 'object' && tokenEntity.notes ? tokenEntity.notes : {}),
        },
        receipt: tokenEntity.receipt || paymentNotes.receipt || paymentNotes.nach_txn_id || null,
      };
      const mandate = await findMandateForRazorpayToken(mergedToken);
      if (!mandate) {
        console.warn(
          '[RazorpayWebhook] No mandate for token event',
          eventName,
          tokenEntity?.id,
          'notes=',
          JSON.stringify(mergedToken.notes || {})
        );
        return res.status(200).json({ status: 1, message: 'mandate not found' });
      }

      if (tokenEntity.id) {
        await db
          .update(
            TABLES.MANDATE_REGISTRATIONS,
            {
              razorpay_token_id: tokenEntity.id,
              razorpay_customer_id: tokenEntity.customer_id || mandate.razorpay_customer_id || null,
              provider_response: toJson({ webhook: event, token: tokenEntity }),
              updated_at: getDbTimestamp(),
            },
            'id = ?',
            [mandate.id]
          )
          .catch(() => {});
      }

      const mapped = razorpayMandateService.normalizeTokenStatus(tokenEntity);
      const txnId = mandate.nach_txn_id || mandate.mandate_request_id;
      if (mapped === 'registered' || eventName === 'token.confirmed') {
        await mandateService.handleMandateCompletion(txnId, {
          ...tokenEntity,
          status: 'confirmed',
          nachId: txnId,
        });
      } else if (mapped === 'failed' || eventName === 'token.rejected' || eventName === 'token.cancelled') {
        await mandateService.handleMandateFailure(txnId, {
          ...tokenEntity,
          status: 'rejected',
          reasonDesc: tokenEntity.recurring_details?.failure_reason || eventName,
          nachId: txnId,
        });
      }
      return res.status(200).json({ status: 1, message: 'token processed' });
    }

    if (eventName === 'payment.captured' || eventName === 'payment.failed') {
      const payment = payload.payment?.entity || payload.payment || {};
      const orderId = payment.order_id;
      const paymentId = payment.id;
      let transaction = null;
      if (orderId) {
        transaction = await db
          .select(TABLES.PAYMENT_TRANSACTIONS, '*', 'razorpay_order_id = ? ORDER BY id DESC LIMIT 1', [orderId])
          .catch(() => null);
      }
      if (!transaction && paymentId) {
        transaction = await db
          .select(TABLES.PAYMENT_TRANSACTIONS, '*', 'razorpay_payment_id = ? ORDER BY id DESC LIMIT 1', [paymentId])
          .catch(() => null);
      }
      if (!transaction && payment.notes?.merchant_txnid) {
        transaction = await db.select(TABLES.PAYMENT_TRANSACTIONS, '*', 'merchant_txnid = ?', [
          payment.notes.merchant_txnid,
        ]);
      }

      if (transaction) {
        if (eventId) {
          await db
            .update(
              TABLES.PAYMENT_TRANSACTIONS,
              { webhook_event_id: eventId, webhook_payload: toJson(event), updated_at: getDbTimestamp() },
              'id = ?',
              [transaction.id]
            )
            .catch(() => {});
        }
        if (eventName === 'payment.captured') {
          await confirmRazorpayPayment(transaction, payment);
        } else {
          await db
            .update(
              TABLES.PAYMENT_TRANSACTIONS,
              {
                status: 'failed',
                razorpay_payment_id: paymentId || null,
                error_message: payment.error_description || 'payment.failed',
                webhook_payload: toJson(event),
                updated_at: getDbTimestamp(),
              },
              'id = ?',
              [transaction.id]
            )
            .catch(() => {});
        }
      } else if (payment.notes?.repayment_id && eventName === 'payment.captured') {
        await mandateService.settleDebitIfComplete(Number(payment.notes.repayment_id), paymentId);
      }

      return res.status(200).json({ status: 1, message: 'payment processed' });
    }

    if (eventName === 'payment_link.paid') {
      const link = payload.payment_link?.entity || payload.payment_link || {};
      const payment = payload.payment?.entity || payload.payment || {};
      const linkId = link.id;
      let transaction = null;
      if (linkId) {
        transaction = await db
          .select(TABLES.PAYMENT_TRANSACTIONS, '*', 'razorpay_payment_link_id = ? ORDER BY id DESC LIMIT 1', [linkId])
          .catch(() => null);
      }
      if (!transaction && link.reference_id) {
        transaction = await db.select(TABLES.PAYMENT_TRANSACTIONS, '*', 'merchant_txnid = ?', [link.reference_id]);
      }
      if (transaction && payment?.id) {
        if (eventId) {
          await db
            .update(
              TABLES.PAYMENT_TRANSACTIONS,
              {
                webhook_event_id: eventId,
                razorpay_payment_link_id: linkId || transaction.razorpay_payment_link_id,
                webhook_payload: toJson(event),
                updated_at: getDbTimestamp(),
              },
              'id = ?',
              [transaction.id]
            )
            .catch(() => {});
        }
        const fetched = payment.status ? payment : await razorpayPaymentService.fetchPayment(payment.id);
        await confirmRazorpayPayment(transaction, fetched);
      }
      return res.status(200).json({ status: 1, message: 'payment_link processed' });
    }

    return res.status(200).json({ status: 1, message: 'ignored', event: eventName });
  } catch (error) {
    console.error('[RazorpayWebhook]', error.message);
    return res.status(500).json({ status: 0, message: 'webhook processing failed' });
  }
};
