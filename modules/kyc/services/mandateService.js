const crypto = require('crypto');
const moment = require('moment');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const config = require('../../../config/dotenvConfig');
const { APPLICATION_STATUS, PENAL_INTEREST_RATE } = require('../../../config/constants');
const { getDbTimestamp } = require('../../../utils/common/helpers');
const { digioReferenceId, publicLoanRef } = require('../../../utils/identity/customerIdentity');
const { resolveMandateMaxAmount } = require('../../../utils/mandate/mandateAmount');
const easebuzzAutoCollectService = require('../../../services/payment/easebuzzAutoCollectService');
const razorpayMandateService = require('../../../services/payment/razorpayMandateService');
const notificationService = require('../../../services/notification/notificationService');
const { hasCompletedEsign } = require('../../../utils/loan/esignCompletion');

const MANDATE_REGISTERED_STATUSES = new Set(['registered', 'authorized', 'active', 'success', 'completed']);
const MANDATE_FAILED_STATUSES = new Set(['failed', 'rejected', 'expired', 'revoked', 'cancelled', 'dropped']);
const MANDATE_PENDING_STATUSES = new Set(['initiated', 'pending', 'created', 'processing', 'in_process', 'in progress']);

function extractMandateRecords(value, records = [], seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return records;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item) => extractMandateRecords(item, records, seen));
    return records;
  }

  const status = value.mandate_status || value.state || value.sub_status || value.status;
  const hasProviderStatus = typeof status === 'string' && status.trim().length > 0;
  const hasMandateIdentity = Boolean(
    value.transaction_id || value.merchant_transaction_id || value.mandate_request_id ||
    value.mandate_id || value.id || value.umrn || value.UMRN
  );
  if (hasProviderStatus && (hasMandateIdentity || !value.data)) records.push(value);

  ['data', 'result', 'results', 'mandate', 'mandate_details', 'details', 'response'].forEach((key) => {
    if (value[key] && typeof value[key] === 'object') extractMandateRecords(value[key], records, seen);
  });
  return records;
}

function mandateStatusFromProvider(record) {
  const rawStatus = String(record?.mandate_status || record?.state || record?.sub_status || record?.status || '')
    .toLowerCase()
    .trim();
  if (MANDATE_FAILED_STATUSES.has(rawStatus)) return 'failed';
  if (MANDATE_REGISTERED_STATUSES.has(rawStatus)) return 'registered';
  const umrn = record?.umrn || record?.UMRN || record?.umrNo;
  if (umrn && String(umrn).trim() && String(umrn).trim().toLowerCase() !== 'pending') return 'registered';
  if (MANDATE_PENDING_STATUSES.has(rawStatus)) return 'pending';
  return null;
}

class MandateService {
  _authModeDbValue(authMode) {
    const raw = String(authMode || 'all')
      .toLowerCase()
      .replace(/[\s_-]+/g, '');
    if (['netbanking', 'debitcard', 'aadhaar'].includes(raw)) return raw;
    if (['all', 'any', 'customer', 'hosted', ''].includes(raw)) return 'all';
    return 'all';
  }

  _usesRazorpayNach() {
    const provider = String(config.nachProvider || '').toLowerCase();
    if (provider === 'razorpay') return true;
    if (provider === 'easebuzz') return false;
    return Boolean(config.razorpayKeyId && config.razorpayKeySecret);
  }

  _buildAuthLink(transactionId, storedUrl = null, provider = null) {
    if (storedUrl) return storedUrl;
    const resolvedProvider = String(provider || config.nachProvider || '').toLowerCase();
    if (resolvedProvider === 'razorpay') return null;
    if (resolvedProvider !== 'easebuzz' && this._usesRazorpayNach()) return null;
    const txn = String(transactionId || '').trim();
    if (!txn) return null;
    const apiBase = String(process.env.API_PUBLIC_URL || '').replace(/\/$/, '');
    if (!apiBase) return null;
    return `${apiBase}/api/v1/payment/easebuzz/autocollect/redirect/${encodeURIComponent(txn)}`;
  }

  /**
   * Prefer login mobile, then profile mobile / alternate. Easebuzz requires a 10-digit Indian mobile.
   */
  _resolveCustomerPhone(user, profile = null) {
    const candidates = [
      user?.mobile,
      profile?.mobile,
      profile?.alternate_mobile,
      user?.phone,
    ];
    for (const raw of candidates) {
      const digits = String(raw || '').replace(/\D/g, '');
      if (digits.length >= 10) {
        const phone10 = digits.slice(-10);
        if (/^[6-9]\d{9}$/.test(phone10)) {
          return { phone10, raw: String(raw).trim() };
        }
      }
    }
    return { phone10: '', raw: '' };
  }

  async _notifyCustomerAuthLink({ email, mobile, name, applicationNumber, authLink }) {
    if (!authLink) return;
    try {
      await notificationService.sendMandateAuthorizationEmail(
        email,
        name,
        applicationNumber,
        authLink
      );
    } catch (err) {
      console.error('[MandateService] Mandate email failed (non-blocking):', err.message);
    }
    try {
      await notificationService.sendMandateAuthorizationSms(mobile, applicationNumber, authLink);
    } catch (err) {
      console.error('[MandateService] Mandate SMS failed (non-blocking):', err.message);
    }
  }

  async _requireEsignCompleted(applicationId) {
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, esign_status, application_status',
      'id = ?',
      [applicationId]
    );
    if (!application) throw new Error('Application not found');

    if (await hasCompletedEsign(application)) return application;

    throw new Error(
      'Customer must sign the loan agreement online (e-sign completed) before auto-debit registration or disbursement.'
    );
  }

  /**
   * Determine if an application belongs to a reloan (repeat) customer who is exempt
   * from completing fresh e-mandate registration.
   */
  async isReloanCustomer(applicationId, userId = null) {
    const id = Number(applicationId);
    if (!Number.isFinite(id) || id <= 0) return false;
    try {
      const app = await db.select(
        TABLES.LOAN_APPLICATIONS,
        'id, user_id, reloan_auto_submit, reloan_initiated_by, created_at',
        'id = ?',
        [id]
      );
      if (!app) return false;

      // 1. Explicit reloan flags on application
      if (
        Boolean(app.reloan_auto_submit) ||
        Boolean(app.reloan_initiated_by)
      ) {
        return true;
      }

      const resolvedUserId = userId || app.user_id;
      if (!resolvedUserId) return false;

      // 2. Check if user had any earlier disbursed, closed, or settled loan
      const priorLoan = await db.select(
        TABLES.LOAN_APPLICATIONS,
        'id',
        `user_id = ? AND id != ? AND application_status IN ('disbursed', 'closed', 'settled') AND created_at <= ? LIMIT 1`,
        [resolvedUserId, id, app.created_at || new Date()]
      );
      if (priorLoan) return true;

      // 3. Check if user already has an active/registered mandate in the system
      const priorMandate = await this.findReusableMandate(resolvedUserId, id);
      if (priorMandate) return true;

      return false;
    } catch (err) {
      console.warn(`[MandateService] isReloanCustomer check error for app ${applicationId}:`, err.message);
      return false;
    }
  }

  /**
   * Find a previously authorized or registered mandate for a user across prior loans.
   * F6: only reusable when bank fingerprint matches current disbursal bank.
   */
  async findReusableMandate(userId, excludeAppId = null) {
    if (!userId) return null;
    const whereClause = excludeAppId
      ? `user_id = ? AND (loan_application_id IS NULL OR loan_application_id != ?) AND status IN ('registered', 'authorized', 'active', 'success')`
      : `user_id = ? AND status IN ('registered', 'authorized', 'active', 'success')`;
    const params = excludeAppId ? [userId, excludeAppId] : [userId];

    const { mandateMatchesCurrentBank } = require('../../../services/fraud/bankMandateGate');

    // Priority 1: Has a valid UMRN and easebuzz/NACH registration
    const withUmrn = await db.select(
      TABLES.MANDATE_REGISTRATIONS,
      '*',
      `${whereClause} AND umrn IS NOT NULL AND umrn != '' ORDER BY id DESC LIMIT 1`,
      params
    );
    if (withUmrn && (await mandateMatchesCurrentBank(withUmrn, userId))) return withUmrn;

    // Priority 2: Any registered mandate that matches current bank
    const any = await db.select(
      TABLES.MANDATE_REGISTRATIONS,
      '*',
      `${whereClause} ORDER BY id DESC LIMIT 1`,
      params
    );
    if (any && (await mandateMatchesCurrentBank(any, userId))) return any;
    return null;
  }

  /**
   * When mandate is already registered but application_status is still
   * mandate_pending / esign_* — advance to payment_pending (disbursal sheet).
   * Fixes reloan carry-forward drift (registered mandate, stuck mandate_pending).
   */
  async advanceRegisteredMandateToPaymentPending(applicationId, options = {}) {
    const app = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, user_id, mandate_status, application_status, customer_status, esign_status',
      'id = ?',
      [applicationId]
    );
    if (!app) return { advanced: false, reason: 'not_found' };

    const appStatus = String(app.application_status || '').toLowerCase();
    const loanMandate = String(app.mandate_status || '').toLowerCase();
    const advanceFrom = new Set(['mandate_pending', 'esign_completed', 'esign_pending']);
    if (!advanceFrom.has(appStatus)) {
      return {
        advanced: false,
        reason: 'status_not_eligible',
        mandate_status: app.mandate_status || null,
        application_status: app.application_status,
      };
    }

    if (!(await hasCompletedEsign(app))) {
      return {
        advanced: false,
        reason: 'esign_not_completed',
        mandate_status: app.mandate_status || null,
        application_status: app.application_status,
      };
    }

    let isRegistered = MANDATE_REGISTERED_STATUSES.has(loanMandate);
    if (!isRegistered) {
      const rows = await db.selectAll(
        TABLES.MANDATE_REGISTRATIONS,
        'id, status, umrn, nach_txn_id, mandate_request_id',
        'loan_application_id = ?',
        [applicationId],
        'ORDER BY id DESC'
      );
      isRegistered = (rows || []).some((row) => {
        const st = String(row.status || '').toLowerCase();
        if (!MANDATE_REGISTERED_STATUSES.has(st)) return false;
        const umrn = String(row.umrn || '').trim();
        const hasUmrn = umrn && umrn.toLowerCase() !== 'pending';
        const isManual = String(row.nach_txn_id || row.mandate_request_id || '').startsWith('MANUAL-');
        return hasUmrn || isManual || st === 'registered';
      });
    }
    if (!isRegistered) {
      return {
        advanced: false,
        reason: 'mandate_not_registered',
        mandate_status: app.mandate_status || null,
        application_status: app.application_status,
      };
    }

    const now = getDbTimestamp();
    const previousStatus = app.application_status;
    await db.update(
      TABLES.LOAN_APPLICATIONS,
      {
        application_status: APPLICATION_STATUS.PAYMENT_PENDING,
        customer_status: APPLICATION_STATUS.PAYMENT_PENDING,
        mandate_status: 'registered',
        updated_at: now,
      },
      'id = ?',
      [applicationId]
    );

    try {
      const { updateApplicationStep, STEP_STATUS } = require('../../loan/services/application/loanService');
      await updateApplicationStep(app.user_id, 'mandate', STEP_STATUS.COMPLETED, applicationId).catch(() => {});
      await updateApplicationStep(app.user_id, 'emandate', STEP_STATUS.COMPLETED, applicationId).catch(() => {});
    } catch (_) {}

    try {
      const statusAuditService = require('../../loan/services/journey/statusAuditService');
      await statusAuditService.logApplicationStatusChange({
        applicationId,
        previousStatus: previousStatus || null,
        newStatus: APPLICATION_STATUS.PAYMENT_PENDING,
        adminId: options.adminId || null,
        userId: app.user_id,
        metadata: {
          workflow_action: options.workflowAction || 'registered_mandate_advanced_to_payment_pending',
          from_mandate_status: app.mandate_status,
        },
      });
    } catch (_) {}

    try {
      const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
      const { clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
      clearApplicationDetailCache(applicationId);
      await clearApplicationStakeholderCaches(applicationId);
    } catch (_) {}
    this._broadcastMandateUpdated(applicationId, 'registered');

    return {
      advanced: true,
      mandate_status: 'registered',
      application_status: APPLICATION_STATUS.PAYMENT_PENDING,
      previous_status: previousStatus,
    };
  }

  /**
   * Automatically handles e-Mandate for a reloan customer:
   * Reuses the existing authorized mandate, records/links the registration for the new loan,
   * advances application_status to 'payment_pending' (ready for disbursal),
   * and completes the mandate step.
   */
  async handleReloanMandate(application, options = {}) {
    const applicationId = application.id;
    const userId = application.user_id;
    const now = getDbTimestamp();

    // F6: only reuse when bank fingerprint matches (findReusableMandate enforces this)
    const priorMandate = await this.findReusableMandate(userId, applicationId);
    if (!priorMandate) {
      return {
        success: false,
        reason: 'no_reusable_mandate_for_current_bank',
        message: 'Prior e-mandate cannot be reused — bank account changed. Customer must complete fresh e-mandate.',
      };
    }

    const existingCurrent = await db.select(
      TABLES.MANDATE_REGISTRATIONS,
      '*',
      'loan_application_id = ? ORDER BY id DESC LIMIT 1',
      [applicationId]
    );

    // This loan's ceiling = 3× EMI. Reuse prior UMRN only when its authorization covers it.
    const firstRepayment = await db.select(
      TABLES.REPAYMENTS,
      'id, amount',
      'loan_application_id = ? ORDER BY due_date ASC, id ASC LIMIT 1',
      [applicationId]
    );
    const computedMax = resolveMandateMaxAmount(application, firstRepayment);
    const priorMax = parseFloat(priorMandate?.mandate_amount);
    const priorOk = Number.isFinite(priorMax) && priorMax > 0;
    if (priorOk && priorMax < computedMax) {
      return {
        success: false,
        reason: 'prior_mandate_ceiling_too_low',
        message: `Prior e-mandate ceiling ₹${Math.ceil(priorMax)} is below this loan's required ₹${computedMax}. Customer must complete fresh e-mandate.`,
        computed_max: computedMax,
        prior_max: Math.ceil(priorMax),
      };
    }
    const mandateAmount = priorOk ? Math.max(1, Math.ceil(priorMax)) : computedMax;

    if (existingCurrent) {
      await db.update(
        TABLES.MANDATE_REGISTRATIONS,
        {
          status: 'registered',
          umrn: priorMandate?.umrn || existingCurrent.umrn || null,
          provider: priorMandate?.provider || existingCurrent.provider || 'easebuzz',
          mandate_type: priorMandate?.mandate_type || existingCurrent.mandate_type || 'nach',
          nach_txn_id: priorMandate?.nach_txn_id || existingCurrent.nach_txn_id || `RELOAN_${applicationId}`,
          mandate_request_id: priorMandate?.mandate_request_id || existingCurrent.mandate_request_id || `RELOAN_${applicationId}`,
          access_key: priorMandate?.access_key || existingCurrent.access_key || null,
          customer_authentication_id: priorMandate?.customer_authentication_id || existingCurrent.customer_authentication_id || null,
          easebuzz_mandate_id: priorMandate?.easebuzz_mandate_id || existingCurrent.easebuzz_mandate_id || null,
          mandate_amount: mandateAmount,
          is_manual_verified: 1,
          provider_response: JSON.stringify({
            reloan: true,
            reused_from_mandate_id: priorMandate?.id || null,
            reused_from_application_id: priorMandate?.loan_application_id || null,
            umrn: priorMandate?.umrn || null,
            carried_forward_at: now,
          }),
          registered_at: now,
          updated_at: now,
        },
        'id = ?',
        [existingCurrent.id]
      );
    } else {
      const mandateRow = {
        loan_application_id: applicationId,
        user_id: userId,
        mandate_request_id: priorMandate?.mandate_request_id || `RELOAN_${applicationId}_${Date.now()}`.slice(0, 40),
        nach_txn_id: priorMandate?.nach_txn_id || `RELOAN_${applicationId}`,
        provider: priorMandate?.provider || 'easebuzz',
        mandate_type: priorMandate?.mandate_type || 'nach',
        auth_mode: priorMandate?.auth_mode || 'hosted',
        mandate_amount: mandateAmount,
        status: 'registered',
        umrn: priorMandate?.umrn || null,
        frequency: priorMandate?.frequency || 'AS_AND_WHEN_PRESENTED',
        customer_authentication_id: priorMandate?.customer_authentication_id || null,
        access_key: priorMandate?.access_key || null,
        easebuzz_mandate_id: priorMandate?.easebuzz_mandate_id || null,
        is_manual_verified: 1,
        provider_response: JSON.stringify({
          reloan: true,
          reused_from_mandate_id: priorMandate?.id || null,
          reused_from_application_id: priorMandate?.loan_application_id || null,
          umrn: priorMandate?.umrn || null,
          carried_forward_at: now,
        }),
        registered_at: now,
        created_at: now,
        updated_at: now,
      };
      if (options.adminId) mandateRow.initiated_by_admin_id = options.adminId;

      try {
        await db.insert(TABLES.MANDATE_REGISTRATIONS, mandateRow);
      } catch (insertErr) {
        const msg = String(insertErr.message || '');
        if (msg.includes('initiated_by_admin_id') || msg.includes('is_manual_verified') || msg.includes('registered_at')) {
          delete mandateRow.initiated_by_admin_id;
          delete mandateRow.is_manual_verified;
          delete mandateRow.registered_at;
          await db.insert(TABLES.MANDATE_REGISTRATIONS, mandateRow);
        } else {
          console.warn('[MandateService] Reloan mandate insert non-fatal error:', insertErr.message);
        }
      }
    }

    // Advance application directly to payment_pending
    const previousStatus = application.application_status;
    await db.update(
      TABLES.LOAN_APPLICATIONS,
      {
        application_status: APPLICATION_STATUS.PAYMENT_PENDING,
        customer_status: APPLICATION_STATUS.PAYMENT_PENDING,
        mandate_status: 'registered',
        mandate_type: 'nach',
        updated_at: now,
      },
      'id = ?',
      [applicationId]
    );

    // Update customer journey steps
    try {
      const { updateApplicationStep, STEP_STATUS } = require('../../loan/services/application/loanService');
      await updateApplicationStep(userId, 'mandate', STEP_STATUS.COMPLETED, applicationId).catch(() => {});
      await updateApplicationStep(userId, 'emandate', STEP_STATUS.COMPLETED, applicationId).catch(() => {});
    } catch (_) {}

    // Audit trail
    try {
      const statusAuditService = require('../../loan/services/journey/statusAuditService');
      await statusAuditService.logApplicationStatusChange({
        applicationId,
        previousStatus: previousStatus || null,
        newStatus: APPLICATION_STATUS.PAYMENT_PENDING,
        adminId: options.adminId || null,
        userId,
        reason: priorMandate?.umrn
          ? `Reloan customer: e-Mandate auto-reused from prior loan (UMRN: ${priorMandate.umrn})`
          : 'Reloan customer: e-Mandate auto-registered for repeat borrower (no customer re-auth required)',
        metadata: {
          workflow_action: 'reloan_mandate_reused',
          reloan: true,
          reused_from_mandate_id: priorMandate?.id || null,
          umrn: priorMandate?.umrn || null,
        },
      });
    } catch (auditErr) {
      console.warn('[MandateService] Status audit log skipped:', auditErr.message);
    }

    // Broadcast socket event so customer and admin dashboards update in real time
    try {
      const socketService = require('../../../utils/infra/socket');
      socketService.broadcast('APPLICATION_UPDATED', {
        applicationId,
        type: 'mandate_registered',
        status: APPLICATION_STATUS.PAYMENT_PENDING,
        mandateStatus: 'registered',
        reloan: true,
      });
    } catch (_) {}

    try {
      const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
      const { clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
      clearApplicationDetailCache(applicationId);
      await clearApplicationStakeholderCaches(applicationId);
    } catch (_) {}

    return {
      success: true,
      reloan: true,
      reusedMandate: Boolean(priorMandate),
      umrn: priorMandate?.umrn || null,
      mandate_status: 'registered',
      application_status: APPLICATION_STATUS.PAYMENT_PENDING,
      message: 'Reloan customer: existing e-Mandate linked successfully. Ready for disbursement.',
    };
  }

  async _insertMandateRow(mandateRow) {
    try {
      await db.insert(TABLES.MANDATE_REGISTRATIONS, mandateRow);
    } catch (insertErr) {
      const msg = String(insertErr.message || '');
      if (msg.includes('bank_account_fingerprint')) {
        delete mandateRow.bank_account_fingerprint;
        await db.insert(TABLES.MANDATE_REGISTRATIONS, mandateRow);
      } else if (msg.includes('initiated_by_admin_id')) {
        delete mandateRow.initiated_by_admin_id;
        await db.insert(TABLES.MANDATE_REGISTRATIONS, mandateRow);
      } else if (
        msg.includes('nach_txn_id') ||
        msg.includes('authorization_url') ||
        msg.includes('digitap_debit_id') ||
        msg.includes('mandate_form') ||
        msg.includes('razorpay_')
      ) {
        delete mandateRow.nach_txn_id;
        delete mandateRow.authorization_url;
        delete mandateRow.digitap_debit_id;
        delete mandateRow.mandate_form;
        delete mandateRow.razorpay_customer_id;
        delete mandateRow.razorpay_token_id;
        delete mandateRow.razorpay_invoice_id;
        await db.insert(TABLES.MANDATE_REGISTRATIONS, mandateRow);
      } else {
        throw insertErr;
      }
    }
  }

  async _markMandatePending(application, applicationId, options, reason, provider, authMode) {
    const previousStatus = application.application_status;
    await db.update(
      TABLES.LOAN_APPLICATIONS,
      {
        application_status: APPLICATION_STATUS.MANDATE_PENDING,
        customer_status: APPLICATION_STATUS.MANDATE_PENDING,
        mandate_status: 'pending',
        mandate_type: 'nach',
        updated_at: getDbTimestamp(),
      },
      'id = ?',
      [applicationId]
    );

    if (previousStatus !== APPLICATION_STATUS.MANDATE_PENDING) {
      const statusAuditService = require('../../loan/services/journey/statusAuditService');
      await statusAuditService.logApplicationStatusChange({
        applicationId,
        previousStatus,
        newStatus: APPLICATION_STATUS.MANDATE_PENDING,
        adminId: options.adminId || null,
        userId: application.user_id,
        reason,
        metadata: {
          workflow_action: 'mandate_initiated',
          provider,
          auth_mode: authMode,
        },
      });
    }
  }

  async _initiateRazorpayMandateAfterEsign(applicationId, mandateType, options, ctx) {
    const { application, user, profile, bankDetails, customerName, email, phone10 } = ctx;
    razorpayMandateService.assertReady();

    const firstRepayment = await db.select(
      TABLES.REPAYMENTS,
      'id, amount',
      'loan_application_id = ? ORDER BY due_date ASC, id ASC LIMIT 1',
      [applicationId]
    );
    const mandateAmount = resolveMandateMaxAmount(application, firstRepayment);
    const maxAmountPaise = Math.round(Number(mandateAmount) * 100);
    const startDate = moment().add(1, 'day').format('YYYY-MM-DD');
    const endDate = application.due_date
      ? moment(application.due_date).add(30, 'years').format('YYYY-MM-DD')
      : moment().add(40, 'years').format('YYYY-MM-DD');

    const authMode = this._authModeDbValue(
      options.authMode || options.auth_mode || config.razorpayEnachAuthType || 'all'
    );
    const nachTxnId = `IR${applicationId}${Date.now()}`.slice(0, 40);
    const frontendReturn = String(config.razorpayEnachFrontendReturnUrl || '').replace(/\/$/, '');

    const linkResponse = await razorpayMandateService.createRegistrationLink({
      customer: {
        name: customerName,
        email,
        contact: phone10,
        description: `eNACH for loan ${publicLoanRef(application) || applicationId}`,
      },
      bankAccount: {
        beneficiaryName: bankDetails.account_holder_name || customerName,
        accountNumber: bankDetails.account_number,
        accountType: bankDetails.account_type || 'savings',
        ifsc: bankDetails.ifsc_code,
      },
      maxAmountPaise,
      receipt: nachTxnId,
      notes: {
        application_id: String(applicationId),
        nach_txn_id: nachTxnId,
        user_id: String(application.user_id),
      },
      authType: authMode === 'all' ? 'all' : authMode,
      callbackUrl: frontendReturn || undefined,
    });

    const authLink = linkResponse.short_url || linkResponse.shortUrl || null;
    if (!authLink) throw new Error('Razorpay did not return a registration short_url');

    const razorpayCustomerId =
      linkResponse.customer_id ||
      linkResponse.customer_details?.id ||
      null;
    const razorpayInvoiceId = linkResponse.id || linkResponse.invoice_id || null;
    const customerAuthenticationId = crypto.randomUUID().replace(/-/g, '');

    const { bankFingerprint } = require('../../../utils/fraud/bankFingerprint');
    const bankFp = bankFingerprint(bankDetails);
    const mandateRow = {
      loan_application_id: applicationId,
      user_id: application.user_id,
      mandate_request_id: nachTxnId,
      nach_txn_id: nachTxnId,
      provider: 'razorpay',
      mandate_type: 'nach',
      auth_mode: this._authModeDbValue(authMode),
      mandate_amount: mandateAmount,
      start_date: startDate,
      end_date: endDate,
      status: 'initiated',
      frequency: 'AS_AND_WHEN_PRESENTED',
      reference_id: digioReferenceId(application, applicationId),
      customer_authentication_id: customerAuthenticationId,
      authorization_url: authLink,
      razorpay_customer_id: razorpayCustomerId,
      razorpay_invoice_id: razorpayInvoiceId,
      bank_account_fingerprint: bankFp || null,
      provider_response: JSON.stringify({
        linkResponse,
        bank_account_fingerprint: bankFp || null,
        account_number_masked: bankDetails.account_number_masked || null,
        ifsc_code: bankDetails.ifsc_code || null,
      }),
      status_sync_attempts: 0,
      last_status_sync_at: null,
      next_status_sync_at: moment().add(1, 'minute').format('YYYY-MM-DD HH:mm:ss'),
      last_status_sync_error: null,
      created_at: getDbTimestamp(),
    };
    if (options.adminId) mandateRow.initiated_by_admin_id = options.adminId;

    await this._insertMandateRow(mandateRow);
    await this._markMandatePending(
      application,
      applicationId,
      options,
      `Razorpay eNACH mandate registration initiated (${authMode})`,
      'razorpay',
      authMode
    );

    await this._notifyCustomerAuthLink({
      email,
      mobile: phone10,
      name: customerName,
      applicationNumber: publicLoanRef(application) || digioReferenceId(application, applicationId),
      authLink,
    });

    return {
      success: true,
      mandateId: nachTxnId,
      mandateType: 'NACH',
      authLink,
      authorizationUrl: authLink,
      nachTxnId,
      customerAuthenticationId,
      authMode,
      provider: 'razorpay',
      razorpayCustomerId,
      razorpayInvoiceId,
      userId: application.user_id,
    };
  }

  /**
   * Initiate eNACH after E-Sign completion (Razorpay or Easebuzz per NACH_PROVIDER).
   * @param {Number} applicationId
   * @param {String} mandateType - 'NACH' (the loan workflow uses eNACH)
   */
  async initiateMandateAfterEsign(applicationId, mandateType = 'NACH', options = {}) {
    try {
      const useRazorpay = this._usesRazorpayNach();
      console.log(
        `[MandateService] Initiating ${useRazorpay ? 'Razorpay' : 'Easebuzz'} eNACH for application: ${applicationId}`
      );

      if (useRazorpay) {
        razorpayMandateService.assertReady();
      } else {
        easebuzzAutoCollectService.assertReady();
      }

      await this._requireEsignCompleted(applicationId);
      const application = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
      if (!application) throw new Error('Application not found');

      // 1. If mandate is already registered, advance to payment_pending if still stuck
      if (String(application.mandate_status || '').toLowerCase() === 'registered') {
        console.log(`[MandateService] Application ${applicationId} already has registered mandate status.`);
        const advanced = await this.advanceRegisteredMandateToPaymentPending(applicationId, {
          workflowAction: 'initiate_after_esign_already_registered',
        });
        return {
          success: true,
          alreadyRegistered: true,
          advanced: advanced.advanced === true,
          message: advanced.advanced
            ? 'e-Mandate already registered — application advanced to payment pending'
            : 'e-Mandate already registered for this application',
          mandate_status: 'registered',
          application_status: advanced.application_status || application.application_status,
        };
      }

      // 2. Reloan: reuse prior registered mandate only when same-bank fingerprint matches
      // → payment_pending. If nothing reusable (bank changed / legacy / never registered),
      // fall through to fresh Easebuzz — never hard-fail with no_reusable_mandate_for_current_bank.
      if (!options.forceNew) {
        const isReloan = await this.isReloanCustomer(applicationId, application.user_id);
        if (isReloan) {
          console.log(
            `[MandateService] Application ${applicationId} is a RELOAN. Attempting same-bank mandate reuse.`
          );
          const reloanResult = await this.handleReloanMandate(application, options);
          if (reloanResult?.success) return reloanResult;
          console.warn(
            `[MandateService] Reloan reuse skipped for app ${applicationId}: ${
              reloanResult?.reason || reloanResult?.message || 'unknown'
            }. Starting fresh ${useRazorpay ? 'Razorpay' : 'Easebuzz'} eNACH.`
          );
        }
      }

      const mandateAllowed = new Set([
        APPLICATION_STATUS.ESIGN_COMPLETED,
        APPLICATION_STATUS.MANDATE_PENDING,
      ]);
      const role = String(options.role || '').toLowerCase();
      const canOverride = role === 'super_admin' || role === 'org_admin' || role === 'admin';
      if (!mandateAllowed.has(application.application_status) && !canOverride) {
        throw new Error(
          `e-Mandate cannot be initiated from '${application.application_status}'. Complete e-sign first.`
        );
      }

      if (String(mandateType || '').toUpperCase() === 'UPI') throw new Error('Only eNACH is enabled for this loan flow.');

      const user = await db.select(TABLES.USERS, '*', 'id = ?', [application.user_id]);
      const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [application.user_id]);
      const bankDetails = await db.select(
        TABLES.DISBURSAL_BANK_DETAILS,
        '*',
        'user_id = ? AND is_primary = 1',
        [application.user_id]
      );

      if (!bankDetails) {
        console.warn(`[MandateService] No bank details found for app ${applicationId}. Skipping mandate.`);
        return { success: false, reason: 'no_bank_details' };
      }

      const bankVerified =
        Number(bankDetails.is_verified) === 1 ||
        Number(bankDetails.is_manual_verified) === 1 ||
        String(bankDetails.penny_drop_status || '').toLowerCase() === 'success';
      if (!bankVerified) {
        return {
          success: false,
          reason:
            'Bank account is not verified. Complete Digitap KYC Step 3 (Verify bank ₹1 or manual verify) before Register mandate.',
        };
      }

      const customerName =
        profile?.full_name ||
        user?.full_name ||
        bankDetails.account_holder_name ||
        'Customer';
      const email = profile?.personal_email || user?.email || '';
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error(
          `A valid customer email is required to register an ${useRazorpay ? 'Razorpay' : 'Easebuzz'} eNACH mandate. Update the customer profile and retry.`
        );
      }
      const { phone10 } = this._resolveCustomerPhone(user, profile);
      if (phone10.length !== 10) {
        throw new Error(
          'Customer mobile is missing or invalid. Update login/profile phone (10-digit Indian mobile) before Register e-mandate.'
        );
      }

      if (useRazorpay) {
        return this._initiateRazorpayMandateAfterEsign(applicationId, mandateType, options, {
          application,
          user,
          profile,
          bankDetails,
          customerName,
          email,
          phone10,
        });
      }

      const firstRepayment = await db.select(
        TABLES.REPAYMENTS,
        'id, amount',
        'loan_application_id = ? ORDER BY due_date ASC, id ASC LIMIT 1',
        [applicationId]
      );
      const mandateAmount = resolveMandateMaxAmount(application, firstRepayment);
      const startDate = moment().add(1, 'day').format('YYYY-MM-DD');
      const endDate = application.due_date
        ? moment(application.due_date).add(30, 'years').format('YYYY-MM-DD')
        : moment().add(40, 'years').format('YYYY-MM-DD');

      const authMode = 'hosted'; // Easebuzz checkout presents the supported bank authorization methods to the customer.
      const nachTxnId = `IR${applicationId}${Date.now()}`.slice(0, 40);
      const apiBase = String(process.env.API_PUBLIC_URL || process.env.BACKEND_URL || '').replace(/\/$/, '');
      if (!apiBase) throw new Error('API_PUBLIC_URL must be configured for Easebuzz callbacks and mandate handoff.');
      const accessResponse = await easebuzzAutoCollectService.generateAccessKey({
        transactionId: nachTxnId,
        amount: mandateAmount,
        email,
        phone: phone10,
        startDate,
        endDate,
        requestType: 'SEAMLESS',
      });
      const accessKey = accessResponse.access_key || accessResponse.accessKey || accessResponse.data?.access_key;
      if (!accessKey) throw new Error(accessResponse.message || 'Easebuzz did not return an access_key');
      const mandateForm = easebuzzAutoCollectService.buildMandateForm({
        accessKey,
        accountNumber: bankDetails.account_number,
        accountType: bankDetails.account_type || 'savings',
        accountHolderName: String(bankDetails.account_holder_name || customerName).replace(/[^A-Za-z\s]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Customer',
        ifsc: bankDetails.ifsc_code,
        mandateType: 'ENACH',
      });
      const authLink = `${apiBase}/api/v1/payment/easebuzz/autocollect/redirect/${encodeURIComponent(nachTxnId)}`;
      const customerAuthenticationId = crypto.randomUUID().replace(/-/g, '');

      const { bankFingerprint } = require('../../../utils/fraud/bankFingerprint');
      const bankFp = bankFingerprint(bankDetails);
      const mandateRow = {
        loan_application_id: applicationId,
        user_id: application.user_id,
        mandate_request_id: nachTxnId,
        nach_txn_id: nachTxnId,
        provider: 'easebuzz',
        mandate_type: 'nach',
        auth_mode: this._authModeDbValue(authMode),
        mandate_amount: mandateAmount,
        start_date: startDate,
        end_date: endDate,
        status: 'initiated',
        frequency: 'AS_AND_WHEN_PRESENTED',
        reference_id: digioReferenceId(application, applicationId),
        customer_authentication_id: customerAuthenticationId,
        access_key: accessKey,
        authorization_url: authLink,
        mandate_form: JSON.stringify(mandateForm),
        bank_account_fingerprint: bankFp || null,
        provider_response: JSON.stringify({
          accessResponse,
          mock: Boolean(accessResponse.mock),
          bank_account_fingerprint: bankFp || null,
          account_number_masked: bankDetails.account_number_masked || null,
          ifsc_code: bankDetails.ifsc_code || null,
        }),
        status_sync_attempts: 0,
        last_status_sync_at: null,
        next_status_sync_at: moment().add(1, 'minute').format('YYYY-MM-DD HH:mm:ss'),
        last_status_sync_error: null,
        created_at: getDbTimestamp(),
      };
      if (options.adminId) mandateRow.initiated_by_admin_id = options.adminId;

      await this._insertMandateRow(mandateRow);
      await this._markMandatePending(
        application,
        applicationId,
        options,
        `Easebuzz eNACH mandate registration initiated (${authMode})`,
        'easebuzz',
        authMode
      );

      if (accessResponse.mock && config.easebuzzAutoCollectMockMode) {
        await this.handleMandateCompletion(nachTxnId, {
          status: 'active',
          umrn: `MOCKUMRN${Date.now()}`,
          nachId: nachTxnId,
          authType: 'Electronic',
        });
      }

      await this._notifyCustomerAuthLink({
        email,
        mobile: phone10,
        name: customerName,
        applicationNumber: publicLoanRef(application) || digioReferenceId(application, applicationId),
        authLink,
      });

      return {
        success: true,
        mandateId: nachTxnId,
        mandateType: 'NACH',
        authLink,
        authorizationUrl: authLink,
        mandateForm,
        nachTxnId,
        customerAuthenticationId,
        authMode,
        provider: 'easebuzz',
        userId: application.user_id,
      };
    } catch (error) {
      console.error(`[MandateService] Error initiating mandate for app ${applicationId}:`, error.message);
      // Do not brick the customer CTA on transient Easebuzz/network errors.
      // Definitive bank-gate failures already return { success: false } above without throwing.
      // Provider reject/failed webhooks still set mandate_status via handleMandateFailure.
      throw error;
    }
  }

  /**
   * Re-send the existing Easebuzz authorization link without creating a new mandate.
   */
  async resendMandateAuthLink(applicationId) {
    await this._requireEsignCompleted(applicationId);
    const application = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
    if (!application) throw new Error('Application not found');

    const mandate = await this.getMandateByApplication(applicationId);
    const nachTxnId = mandate?.nach_txn_id || mandate?.mandate_request_id || mandate?.access_key;
    if (!nachTxnId) {
      throw new Error('No mandate authorization link yet. Click Register first to create one.');
    }

    const authLink =
      mandate.authorization_url ||
      mandate.authorizationUrl ||
      this._buildAuthLink(nachTxnId, mandate.authorization_url, mandate.provider);
    if (!authLink) {
      throw new Error('No mandate authorization link available. Click Register first to create one.');
    }

    const user = await db.select(TABLES.USERS, '*', 'id = ?', [application.user_id]);
    const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [application.user_id]);
    const customerName = profile?.full_name || user?.full_name || 'Customer';
    const email = profile?.personal_email || user?.email || null;
    const phone = this._resolveCustomerPhone(user, profile).phone10;

    await this._notifyCustomerAuthLink({
      email,
      mobile: phone,
      name: customerName,
      applicationNumber: publicLoanRef(application) || digioReferenceId(application, applicationId),
      authLink,
    });

    return {
      success: true,
      authLink,
      authorizationUrl: authLink,
      mandateId: nachTxnId,
      alreadySent: true,
      userId: application.user_id,
      provider: mandate.provider || (this._usesRazorpayNach() ? 'razorpay' : 'easebuzz'),
    };
  }

  _broadcastMandateUpdated(applicationId, status) {
    if (!applicationId) return;
    try {
      const socketService = require('../../../utils/infra/socket');
      socketService.broadcast('APPLICATION_UPDATED', {
        applicationId,
        type: 'mandate_updated',
        status: status || null,
        message: 'Mandate status updated',
      });
    } catch (err) {
      console.warn('[MandateService] socket broadcast failed:', err.message);
    }
  }

  /**
   * Mandate authorization success (webhook / UI callback / mock / status poll).
   * Does NOT auto-disburse — loan stays payment_pending for Disbursal Sheet.
   */
  async handleMandateCompletion(mandateId, webhookPayload = {}) {
    try {
      console.log(`[MandateService] Processing Easebuzz mandate completion for: ${mandateId}`);

      let mandate = await db.select(
        TABLES.MANDATE_REGISTRATIONS,
        '*',
        'mandate_request_id = ? OR nach_txn_id = ? OR access_key = ? ORDER BY id DESC LIMIT 1',
        [mandateId, mandateId, mandateId]
      );
      if (!mandate && webhookPayload.nachId) {
        mandate = await db.select(
          TABLES.MANDATE_REGISTRATIONS,
          '*',
          'mandate_request_id = ? OR nach_txn_id = ? OR access_key = ? ORDER BY id DESC LIMIT 1',
          [webhookPayload.nachId, webhookPayload.nachId, webhookPayload.nachId]
        );
      }
      if (!mandate) {
        console.warn(`[MandateService] No mandate record found for ID: ${mandateId}`);
        return { success: false, reason: 'not_found' };
      }

      if (mandate.status === 'registered') {
        const advanced = await this.advanceRegisteredMandateToPaymentPending(mandate.loan_application_id, {
          workflowAction: 'mandate_completion_already_registered',
        });
        this._broadcastMandateUpdated(mandate.loan_application_id, 'registered');
        return {
          success: true,
          umrn: mandate.umrn,
          alreadyRegistered: true,
          advanced: advanced.advanced === true,
          application_status: advanced.application_status || null,
        };
      }

      const umrn =
        webhookPayload?.umrn ||
        webhookPayload?.UMRN ||
        webhookPayload?.umrNo ||
        webhookPayload?.MandateDetails?.umrNo ||
        null;

      const applicationId = mandate.loan_application_id;
      const application = await db.select(
        TABLES.LOAN_APPLICATIONS,
        'application_status, user_id',
        'id = ?',
        [applicationId]
      );

      const updateRow = {
        status: 'registered',
        umrn: umrn,
        easebuzz_mandate_id: webhookPayload?.id || webhookPayload?.MandateDetails?.id || null,
        provider_response: JSON.stringify(webhookPayload),
        updated_at: getDbTimestamp(),
      };
      try {
        updateRow.registered_at = getDbTimestamp();
      } catch (_) {
        /* column optional */
      }
      // Snapshot bank fingerprint at registration if not already set
      if (!mandate.bank_account_fingerprint && mandate.user_id) {
        try {
          const { persistBankFingerprintOnMandate, getPrimaryBank } = require('../../../services/fraud/bankMandateGate');
          const bank = await getPrimaryBank(mandate.user_id);
          if (bank) {
            const { bankFingerprint } = require('../../../utils/fraud/bankFingerprint');
            updateRow.bank_account_fingerprint = bankFingerprint(bank);
            await persistBankFingerprintOnMandate(mandate.id, bank).catch(() => {});
          }
        } catch (_) {
          /* optional until migration */
        }
      }

      try {
        await db.update(TABLES.MANDATE_REGISTRATIONS, updateRow, 'id = ?', [mandate.id]);
      } catch (updErr) {
        if (String(updErr.message || '').includes('bank_account_fingerprint')) {
          delete updateRow.bank_account_fingerprint;
          await db.update(TABLES.MANDATE_REGISTRATIONS, updateRow, 'id = ?', [mandate.id]);
        } else {
          throw updErr;
        }
      }

      const previousStatus = application?.application_status;
      await db.update(
        TABLES.LOAN_APPLICATIONS,
        {
          application_status: APPLICATION_STATUS.PAYMENT_PENDING,
          customer_status: APPLICATION_STATUS.PAYMENT_PENDING,
          mandate_status: 'registered',
          updated_at: getDbTimestamp(),
        },
        'id = ?',
        [applicationId]
      );

      if (previousStatus !== APPLICATION_STATUS.PAYMENT_PENDING) {
        const statusAuditService = require('../../loan/services/journey/statusAuditService');
        await statusAuditService.logApplicationStatusChange({
          applicationId,
          previousStatus: previousStatus || null,
          newStatus: APPLICATION_STATUS.PAYMENT_PENDING,
          adminId: null,
          userId: application?.user_id || mandate.user_id,
          reason: `Easebuzz eNACH registered${umrn ? ` (UMRN: ${umrn})` : ''}`,
          metadata: { workflow_action: 'mandate_registered', provider: 'easebuzz' },
        });
      }

      console.log(
        `[MandateService] Easebuzz mandate registered. UMRN: ${umrn}. Ready for disbursal sheet.`
      );
      try {
        const { clearApplicationDetailCache, clearStatusCountsForAdmins } = require('../../admin/services/applications/applicationCache');
        const { clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
        clearApplicationDetailCache(applicationId);
        await clearApplicationStakeholderCaches(applicationId);
        clearStatusCountsForAdmins();
      } catch (_) {}
      this._broadcastMandateUpdated(applicationId, 'registered');
      return { success: true, umrn };
    } catch (error) {
      console.error(
        `[MandateService] Error processing mandate completion for ${mandateId}:`,
        error.message
      );
      throw error;
    }
  }

  async handleMandateFailure(mandateId, webhookPayload = {}) {
    try {
      const mandate = await db.select(
        TABLES.MANDATE_REGISTRATIONS,
        '*',
        'mandate_request_id = ? OR nach_txn_id = ? OR access_key = ? ORDER BY id DESC LIMIT 1',
        [mandateId, mandateId, mandateId]
      );
      if (!mandate) throw new Error(`Mandate ${mandateId} was not found while recording failed status`);

      await db.update(
        TABLES.MANDATE_REGISTRATIONS,
        {
          status: 'failed',
          failure_reason:
            webhookPayload?.reasonDesc ||
            webhookPayload?.reason ||
            webhookPayload?.error ||
            webhookPayload?.rejectBy ||
            'Mandate failed',
          provider_response: JSON.stringify(webhookPayload),
          updated_at: getDbTimestamp(),
        },
        'id = ?',
        [mandate.id]
      );

      // Stale/delayed failure on an older attempt must not undo a registered sibling mandate.
      const siblings = await db.selectAll(
        TABLES.MANDATE_REGISTRATIONS,
        'id, status',
        'loan_application_id = ? AND id <> ?',
        [mandate.loan_application_id, mandate.id]
      );
      const hasRegisteredSibling = (siblings || []).some((row) =>
        MANDATE_REGISTERED_STATUSES.has(String(row.status || '').toLowerCase())
      );
      if (hasRegisteredSibling) {
        try {
          const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
          const { clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
          clearApplicationDetailCache(mandate.loan_application_id);
          await clearApplicationStakeholderCaches(mandate.loan_application_id);
        } catch (_) {}
        return;
      }

      await db.update(
        TABLES.LOAN_APPLICATIONS,
        { mandate_status: 'failed', updated_at: getDbTimestamp() },
        'id = ?',
        [mandate.loan_application_id]
      );
      try {
        const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
        const { clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
        clearApplicationDetailCache(mandate.loan_application_id);
        await clearApplicationStakeholderCaches(mandate.loan_application_id);
      } catch (_) {}
      this._broadcastMandateUpdated(mandate.loan_application_id, 'failed');
    } catch (error) {
      console.error('[MandateService] Error processing mandate failure:', error.message);
      throw error;
    }
  }

  /**
   * Repair loan-level mandate_status when a registered registration (with UMRN or manual verify)
   * exists but a stale failure left la.mandate_status = failed. Makes Disbursal Sheet eligibility match KYC.
   * @returns {{ healed: boolean, mandate_status: string|null, application_status?: string }}
   */
  async reconcileRegisteredMandateDrift(applicationId) {
    const app = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, mandate_status, application_status, customer_status',
      'id = ?',
      [applicationId]
    );
    if (!app) return { healed: false, mandate_status: null };

    const loanMandate = String(app.mandate_status || '').toLowerCase();
    const appStatus = String(app.application_status || '').toLowerCase();
    const terminal = new Set([
      'disbursed',
      'closed',
      'closed_without_full_penalty',
      'settlement_closed',
      'defaulted',
      'rejected',
      'offer_rejected',
    ]);
    if (terminal.has(appStatus)) {
      return { healed: false, mandate_status: app.mandate_status || null, application_status: app.application_status };
    }

    // Heal stuck reloan: loan mandate already registered but app still mandate_pending / esign_*
    if (loanMandate === 'registered') {
      const advanced = await this.advanceRegisteredMandateToPaymentPending(applicationId, {
        workflowAction: 'mandate_registration_drift_healed',
      });
      if (advanced.advanced) {
        return {
          healed: true,
          mandate_status: 'registered',
          application_status: advanced.application_status,
          previous_status: advanced.previous_status,
        };
      }
      return {
        healed: false,
        reason: advanced.reason || 'already_registered',
        mandate_status: 'registered',
        application_status: app.application_status,
      };
    }

    const registeredRows = await db.selectAll(
      TABLES.MANDATE_REGISTRATIONS,
      'id, status, umrn, nach_txn_id, mandate_request_id',
      'loan_application_id = ?',
      [applicationId],
      'ORDER BY id DESC'
    );
    const good = (registeredRows || []).find((row) => {
      const st = String(row.status || '').toLowerCase();
      if (!MANDATE_REGISTERED_STATUSES.has(st)) return false;
      const umrn = String(row.umrn || '').trim();
      const hasUmrn = umrn && umrn.toLowerCase() !== 'pending';
      const isManual = String(row.nach_txn_id || row.mandate_request_id || '').startsWith('MANUAL-');
      return hasUmrn || isManual || st === 'registered';
    });
    if (!good) {
      return { healed: false, mandate_status: app.mandate_status || null, application_status: app.application_status };
    }

    const updateRow = {
      mandate_status: 'registered',
      updated_at: getDbTimestamp(),
    };
    const shouldAdvanceToPaymentPending = [
      'mandate_pending',
      'esign_completed',
      'esign_pending',
    ].includes(appStatus);
    if (shouldAdvanceToPaymentPending || (loanMandate === 'failed' && appStatus === APPLICATION_STATUS.PAYMENT_PENDING)) {
      if (shouldAdvanceToPaymentPending) {
        updateRow.application_status = APPLICATION_STATUS.PAYMENT_PENDING;
        updateRow.customer_status = APPLICATION_STATUS.PAYMENT_PENDING;
      }
    }

    await db.update(TABLES.LOAN_APPLICATIONS, updateRow, 'id = ?', [applicationId]);

    if (updateRow.application_status) {
      try {
        const statusAuditService = require('../../loan/services/journey/statusAuditService');
        await statusAuditService.logApplicationStatusChange({
          applicationId,
          previousStatus: app.application_status,
          newStatus: APPLICATION_STATUS.PAYMENT_PENDING,
          adminId: null,
          metadata: {
            workflow_action: 'mandate_status_reconciled',
            from_mandate_status: app.mandate_status,
            registration_id: good.id,
            umrn: good.umrn || null,
          },
        });
      } catch (_) {}
    }

    try {
      const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
      const { clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
      clearApplicationDetailCache(applicationId);
      await clearApplicationStakeholderCaches(applicationId);
    } catch (_) {}
    this._broadcastMandateUpdated(applicationId, 'registered');

    return {
      healed: true,
      mandate_status: 'registered',
      application_status: updateRow.application_status || app.application_status,
    };
  }

  /**
   * Ops/CM manual e-mandate verify (remark-gated).
   * Marks mandate registered and moves application to payment_pending for Disbursal Sheet.
   */
  async manualVerifyMandate(applicationId, adminId, remark) {
    const remarkText = String(remark || '').trim();
    if (remarkText.length < 10) {
      throw new Error('A remark of at least 10 characters is required for manual e-mandate verification');
    }
    if (!adminId) {
      throw new Error('Admin id is required for manual e-mandate verification');
    }

    await this._requireEsignCompleted(applicationId);

    const application = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
    if (!application) throw new Error('Application not found');

    const terminal = new Set([
      APPLICATION_STATUS.REJECTED,
      APPLICATION_STATUS.OFFER_REJECTED,
      APPLICATION_STATUS.CLOSED,
      APPLICATION_STATUS.CANCELLED,
      APPLICATION_STATUS.DEFAULTED,
      APPLICATION_STATUS.DISBURSED,
    ]);
    if (terminal.has(application.application_status)) {
      throw new Error(
        `This application is in a terminal state (${String(application.application_status).replace(/_/g, ' ')}) and cannot be modified.`
      );
    }

    const allowedStatuses = new Set([
      APPLICATION_STATUS.ESIGN_COMPLETED,
      APPLICATION_STATUS.MANDATE_PENDING,
      APPLICATION_STATUS.PAYMENT_PENDING,
    ]);
    if (!allowedStatuses.has(application.application_status)) {
      throw new Error(
        `e-Mandate cannot be manually verified from '${application.application_status}'. Complete e-sign first.`
      );
    }

    // Idempotent: already registered + payment_pending
    if (
      String(application.mandate_status || '').toLowerCase() === 'registered' &&
      application.application_status === APPLICATION_STATUS.PAYMENT_PENDING
    ) {
      return {
        success: true,
        alreadyRegistered: true,
        message: 'e-Mandate already registered',
        mandate_status: 'registered',
        application_status: APPLICATION_STATUS.PAYMENT_PENDING,
        userId: application.user_id,
      };
    }

    const bankDetails = await db.select(
      TABLES.DISBURSAL_BANK_DETAILS,
      'id, is_verified, is_manual_verified, penny_drop_status',
      'user_id = ? AND is_primary = 1',
      [application.user_id]
    );
    if (!bankDetails) {
      throw new Error('Bank details not found. Complete Digitap KYC Step 3 before manual e-mandate verify.');
    }
    const bankVerified =
      Number(bankDetails.is_verified) === 1 ||
      Number(bankDetails.is_manual_verified) === 1 ||
      String(bankDetails.penny_drop_status || '').toLowerCase() === 'success';
    if (!bankVerified) {
      throw new Error(
        'Bank account is not verified. Complete Digitap KYC Step 3 (Verify bank ₹1 or manual verify) before Manual Verify e-mandate.'
      );
    }

    const now = getDbTimestamp();
    const providerPayload = {
      source: 'manual',
      remark: remarkText,
      adminId,
      verified_at: now,
    };
    const umrn = `MANUAL-${applicationId}-${Date.now()}`;

    let mandate = await db.select(
      TABLES.MANDATE_REGISTRATIONS,
      '*',
      'loan_application_id = ? ORDER BY created_at DESC LIMIT 1',
      [applicationId]
    );

    if (mandate) {
      const updateRow = {
        status: 'registered',
        umrn: mandate.umrn || umrn,
        provider_response: JSON.stringify(providerPayload),
        is_manual_verified: 1,
        verified_by: adminId,
        registered_at: now,
        updated_at: now,
      };
      try {
        await db.update(TABLES.MANDATE_REGISTRATIONS, updateRow, 'id = ?', [mandate.id]);
      } catch (updErr) {
        const msg = String(updErr.message || '');
        if (msg.includes('is_manual_verified') || msg.includes('verified_by') || msg.includes('registered_at')) {
          delete updateRow.is_manual_verified;
          delete updateRow.verified_by;
          delete updateRow.registered_at;
          await db.update(TABLES.MANDATE_REGISTRATIONS, updateRow, 'id = ?', [mandate.id]);
        } else {
          throw updErr;
        }
      }
    } else {
      const requestId = `MANUAL-${applicationId}-${Date.now()}`;
      const mandateRow = {
        loan_application_id: applicationId,
        user_id: application.user_id,
        mandate_request_id: requestId,
        nach_txn_id: requestId,
        provider: 'manual',
        mandate_type: 'nach',
        auth_mode: 'manual',
        mandate_amount: resolveMandateMaxAmount(application),
        status: 'registered',
        umrn,
        frequency: 'AS_AND_WHEN_PRESENTED',
        reference_id: digioReferenceId(application, applicationId),
        access_key: requestId,
        provider_response: JSON.stringify(providerPayload),
        is_manual_verified: 1,
        verified_by: adminId,
        initiated_by_admin_id: adminId,
        registered_at: now,
        created_at: now,
        updated_at: now,
      };
      try {
        await db.insert(TABLES.MANDATE_REGISTRATIONS, mandateRow);
      } catch (insertErr) {
        const msg = String(insertErr.message || '');
        if (
          msg.includes('is_manual_verified') ||
          msg.includes('verified_by') ||
          msg.includes('initiated_by_admin_id') ||
          msg.includes('nach_txn_id') ||
          msg.includes('registered_at') ||
          msg.includes('provider')
        ) {
          delete mandateRow.is_manual_verified;
          delete mandateRow.verified_by;
          delete mandateRow.initiated_by_admin_id;
          delete mandateRow.nach_txn_id;
          delete mandateRow.registered_at;
          delete mandateRow.provider;
          await db.insert(TABLES.MANDATE_REGISTRATIONS, mandateRow);
        } else {
          throw insertErr;
        }
      }
    }

    const previousStatus = application.application_status;
    await db.update(
      TABLES.LOAN_APPLICATIONS,
      {
        application_status: APPLICATION_STATUS.PAYMENT_PENDING,
        customer_status: APPLICATION_STATUS.PAYMENT_PENDING,
        mandate_status: 'registered',
        mandate_type: 'nach',
        updated_at: now,
      },
      'id = ?',
      [applicationId]
    );

    if (previousStatus !== APPLICATION_STATUS.PAYMENT_PENDING) {
      const statusAuditService = require('../../loan/services/journey/statusAuditService');
      await statusAuditService.logApplicationStatusChange({
        applicationId,
        previousStatus: previousStatus || null,
        newStatus: APPLICATION_STATUS.PAYMENT_PENDING,
        adminId,
        userId: application.user_id,
        reason: `e-Mandate manually verified: ${remarkText}`,
        metadata: {
          workflow_action: 'mandate_registered_manual',
          provider: 'manual',
          remark: remarkText,
        },
      });
    }

    try {
      const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
      const { clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
      clearApplicationDetailCache(applicationId);
      await clearApplicationStakeholderCaches(applicationId);
    } catch (_) {}

    this._broadcastMandateUpdated(applicationId, 'registered');

    return {
      success: true,
      message: 'e-Mandate marked as verified (manual)',
      mandate_status: 'registered',
      application_status: APPLICATION_STATUS.PAYMENT_PENDING,
      is_manual_verified: 1,
      umrn,
      userId: application.user_id,
    };
  }

  async getMandateByApplication(applicationId) {
    try {
      let mandate = await db.select(
        TABLES.MANDATE_REGISTRATIONS,
        '*',
        'loan_application_id = ? ORDER BY created_at DESC LIMIT 1',
        [applicationId]
      );
      if (!mandate) {
        const app = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
        if (app?.user_id) {
          const prior = await this.findReusableMandate(app.user_id, applicationId);
          if (prior) {
            mandate = prior;
          }
        }
      }
      if (!mandate) return null;
      const nachTxnId = mandate.nach_txn_id || mandate.mandate_request_id || mandate.access_key;
      const authorizationUrl =
        mandate.authorization_url ||
        this._buildAuthLink(nachTxnId, mandate.authorization_url, mandate.provider);
      const safeMandate = { ...mandate };
      delete safeMandate.mandate_form;
      return {
        ...safeMandate,
        authorization_url: authorizationUrl,
        authLink: authorizationUrl,
        authorizationUrl,
        auth_mode: mandate.auth_mode || null,
      provider: mandate.provider || 'easebuzz',
      };
    } catch (error) {
      console.error('[MandateService] Error fetching mandate:', error.message);
      return null;
    }
  }

  async cancelMandate(applicationId, adminId = null) {
    const mandate = await this.getMandateByApplication(applicationId);
    if (!mandate) throw new Error('No mandate found');
    if (!mandate.umrn) {
      throw new Error('Easebuzz mandate is missing its UMRN for cancellation.');
    }
    throw new Error('Mandate cancellation is not enabled in the current Easebuzz AutoCollect integration. Contact Easebuzz before cancelling an authorized mandate.');
  }

  /**
   * Build EMI + live penalty − part payments debit breakdown for a repayment.
   * Amounts are kept separate so mandate max is never confused with EMI.
   */
  async buildDebitBreakdown(repayment, mandate = null) {
    const regularAmount = Math.round(Number(repayment.amount || 0) * 100) / 100;
    const isOverdue =
      repayment.status === 'overdue' ||
      (repayment.due_date && moment(repayment.due_date).isBefore(moment(), 'day'));
    const storedPenalty = parseFloat(repayment.penalty_component || 0) || 0;
    const daysOverdue =
      isOverdue && repayment.due_date
        ? Math.max(0, moment().startOf('day').diff(moment(repayment.due_date).startOf('day'), 'days'))
        : 0;
    const realtimePenalty = isOverdue
      ? Math.round(regularAmount * (PENAL_INTEREST_RATE || 0.02) * daysOverdue * 100) / 100
      : 0;
    const penaltyAmount = Math.max(storedPenalty, realtimePenalty);

    const partPaymentService = require('../../loan/services/repayment/partPaymentService');
    const paidSoFar = await partPaymentService.getPartialCreditForRepayment(repayment);
    const outstanding = Math.round((regularAmount + penaltyAmount - paidSoFar) * 100) / 100;
    const debitAmount = Math.max(0, outstanding);
    const mandateMax = Math.max(0, Math.round(Number(mandate?.mandate_amount || 0) * 100) / 100);
    const remainingCapacity =
      mandateMax > 0 ? Math.round((mandateMax - debitAmount) * 100) / 100 : null;

    return {
      regularAmount,
      penaltyAmount,
      paidSoFar,
      outstanding,
      debitAmount,
      mandateMax,
      remainingCapacity,
      daysOverdue,
      isOverdue: Boolean(isOverdue),
      dueDate: repayment.due_date || null,
    };
  }

  /**
   * Shared debit validation: active mandate, not cancelled, amount ≤ mandate max, no conflicting in-flight debit.
   * Open EBDR presentments block re-present until fail/success (no 30-minute expiry).
   */
  async validateDebitEligibility(repayment, mandate, breakdown, { skipInFlightCheck = false, settings = null } = {}) {
    const status = String(mandate?.status || '').toLowerCase();
    if (!mandate || !MANDATE_REGISTERED_STATUSES.has(status)) {
      const err = new Error('No active registered e-mandate for this loan. Re-initiate customer e-mandate first.');
      err.code = 'MANDATE_INACTIVE';
      err.breakdown = breakdown;
      throw err;
    }
    if (MANDATE_FAILED_STATUSES.has(status)) {
      const err = new Error(`Mandate is ${status}. Re-initiate customer e-mandate before collecting.`);
      err.code = 'MANDATE_REVOKED';
      err.breakdown = breakdown;
      throw err;
    }
    if (!(breakdown.debitAmount > 0)) {
      const err = new Error('Nothing left to collect on this EMI.');
      err.code = 'NOTHING_DUE';
      err.breakdown = breakdown;
      throw err;
    }
    const mandateMax = Number(breakdown.mandateMax || 0);
    if (mandateMax > 0 && breakdown.debitAmount > mandateMax) {
      const err = new Error(
        `Debit ₹${breakdown.debitAmount} exceeds mandate authorization ceiling ₹${mandateMax}. ` +
          'Ask the customer to re-authorize e-mandate (Setup eMandate) for a higher ceiling.'
      );
      err.code = 'OVER_MANDATE_CAP';
      err.breakdown = breakdown;
      throw err;
    }

    const cfg = settings || (await require('./enachCollectionSettingsService').getSettings().catch(() => null));
    if (cfg?.max_presentation_amount != null && breakdown.debitAmount > Number(cfg.max_presentation_amount)) {
      const err = new Error(
        `Debit ₹${breakdown.debitAmount} exceeds configured max presentation amount ₹${cfg.max_presentation_amount}.`
      );
      err.code = 'OVER_MAX_PRESENTATION';
      err.breakdown = breakdown;
      throw err;
    }

    if (!skipInFlightCheck) {
      const { hasOpenEbdrPresentment } = require('./enachEligibilityService');
      if (hasOpenEbdrPresentment(repayment)) {
        const err = new Error(
          'An eNACH presentment is already pending bank confirmation for this EMI. Wait for settlement.'
        );
        err.code = 'PRESENTMENT_PENDING';
        err.breakdown = breakdown;
        throw err;
      }

      const inFlight = await db.query(
        `SELECT id FROM ${TABLES.PAYMENT_TRANSACTIONS}
         WHERE repayment_id = ?
           AND txn_type = 'auto_debit'
           AND status IN ('initiating', 'initiated', 'verifying', 'accepted')
         LIMIT 1`,
        [repayment.id]
      );
      if (inFlight?.id) {
        const err = new Error('A debit presentment is already in flight for this EMI. Wait for settlement or retry later.');
        err.code = 'DEBIT_IN_FLIGHT';
        err.breakdown = breakdown;
        throw err;
      }
    }

    return true;
  }

  async _presentRazorpayDebit(repayment, mandate, repaymentId) {
    const tokenId = mandate.razorpay_token_id;
    const customerId = mandate.razorpay_customer_id;
    if (!tokenId || !customerId) {
      throw new Error('Razorpay mandate is missing token_id or customer_id');
    }

    const breakdown = await this.buildDebitBreakdown(repayment, mandate);
    await this.validateDebitEligibility(repayment, mandate, breakdown, { skipInFlightCheck: false });

    const {
      debitAmount,
      penaltyAmount,
      regularAmount,
      paidSoFar,
      mandateMax,
      remainingCapacity,
    } = breakdown;

    const amountPaise = Math.round(Number(debitAmount) * 100);
    const merchantTxnId = `RPDR${repaymentId}${Date.now()}`.slice(0, 40);
    const presentmentDate = moment().format('YYYY-MM-DD');

    const user = await db.select(TABLES.USERS, 'email, mobile', 'id = ?', [repayment.user_id]);
    const profile = await db.select(TABLES.USER_PROFILES, 'personal_email, mobile', 'user_id = ?', [repayment.user_id]);
    const email = profile?.personal_email || user?.email || '';
    const contact = this._resolveCustomerPhone(user, profile).phone10;

    const order = await razorpayMandateService.createOrder({
      amountPaise,
      receipt: merchantTxnId,
      notes: {
        repayment_id: String(repaymentId),
        application_id: String(repayment.loan_application_id),
        mandate_request_id: String(mandate.nach_txn_id || mandate.mandate_request_id || ''),
      },
      paymentCapture: 1,
    });

    const payment = await razorpayMandateService.createRecurringPayment({
      email,
      contact,
      amountPaise,
      orderId: order.id,
      customerId,
      tokenId,
      description: `EMI auto-debit #${repaymentId}`,
      notes: {
        repayment_id: String(repaymentId),
        application_id: String(repayment.loan_application_id),
      },
    });

    const paymentId = payment.razorpay_payment_id || payment.id || null;
    const paymentStatus = String(payment.status || '').toLowerCase();

    try {
      await db.insert(TABLES.PAYMENT_TRANSACTIONS, {
        provider: 'razorpay',
        txn_type: 'auto_debit',
        loan_application_id: repayment.loan_application_id,
        repayment_id: repaymentId,
        user_id: repayment.user_id,
        merchant_txnid: merchantTxnId,
        razorpay_order_id: order.id,
        razorpay_payment_id: paymentId,
        amount: debitAmount,
        status: paymentStatus === 'captured' ? 'success' : 'initiated',
        request_payload: JSON.stringify({ order, payment }),
        created_at: getDbTimestamp(),
        updated_at: getDbTimestamp(),
      });
    } catch (insErr) {
      console.warn('[MandateService] Razorpay payment txn insert skipped:', insErr.message);
    }

    const repayUpdate = {
      payment_gateway: 'razorpay',
      transaction_id: merchantTxnId,
      razorpay_order_id: order.id,
      razorpay_payment_id: paymentId,
      gateway_response: JSON.stringify({
        presentedAt: presentmentDate,
        order,
        payment,
        penaltyAmount,
        regularAmount,
        paidSoFar,
        mandateMax,
      }),
    };
    try {
      await db.update(TABLES.REPAYMENTS, repayUpdate, 'id = ?', [repaymentId]);
    } catch (updErr) {
      delete repayUpdate.razorpay_order_id;
      delete repayUpdate.razorpay_payment_id;
      await db.update(TABLES.REPAYMENTS, repayUpdate, 'id = ?', [repaymentId]);
    }

    if (paymentStatus === 'captured' && paymentId) {
      await this.settleDebitIfComplete(repaymentId, paymentId);
    }

    return {
      success: true,
      debitId: paymentId,
      merchantTxnId,
      orderId: order.id,
      result: payment,
      regularAmount,
      penaltyAmount,
      paidSoFar,
      debitAmount,
      mandateMax,
      remainingCapacity,
      breakdown,
      provider: 'razorpay',
    };
  }

  /** Present auto-debit through Razorpay or Easebuzz AutoCollect. */
  async presentDebit(repaymentId, options = {}) {
    const initiationMode = options.initiationMode === 'manual' ? 'manual' : 'automatic';
    const initiatedBy =
      options.initiatedBy ||
      (options.adminId ? `admin:${options.adminId}` : initiationMode === 'automatic' ? 'system' : 'admin');

    const settings =
      options.settings ||
      (await require('./enachCollectionSettingsService').getSettings().catch(() => null));

    if (initiationMode === 'manual' && settings && !settings.manual_enabled) {
      const err = new Error('Manual eNACH presentation is disabled by collection settings.');
      err.code = 'MANUAL_DISABLED';
      throw err;
    }

    const repayment = await db.select(TABLES.REPAYMENTS, '*', 'id = ?', [repaymentId]);
    if (!repayment) throw new Error('Repayment not found');
    if (!['pending', 'under_review', 'overdue'].includes(repayment.status)) {
      throw new Error(`Repayment #${repaymentId} is ${repayment.status}`);
    }

    let mandate = await this.getMandateByApplication(repayment.loan_application_id);
    if (mandate) mandate = await this.refreshMandateStatus(repayment.loan_application_id) || mandate;
    if (!mandate || mandate.status !== 'registered') {
      throw new Error('No registered mandate for this loan');
    }

    const mandateProvider = String(mandate.provider || '').toLowerCase();
    if (mandateProvider === 'razorpay') {
      return this._presentRazorpayDebit(repayment, mandate, repaymentId);
    }
    if (mandateProvider === 'manual') {
      const err = new Error(
        'This mandate was manually verified without a provider token, so auto-debit cannot be presented. Collect manually via payment link, UPI, or bank transfer.'
      );
      err.statusCode = 400;
      err.code = 'MANUAL_MANDATE_NO_TOKEN';
      throw err;
    }
    if (
      mandateProvider !== 'easebuzz' ||
      (!config.easebuzzAutoCollectEnabled && !config.easebuzzAutoCollectMockMode)
    ) {
      const err = new Error(
        `Mandate provider '${mandateProvider || 'unknown'}' is not enabled for auto-debit on this server (NACH_PROVIDER=${config.nachProvider || 'razorpay'}).`
      );
      err.statusCode = 400;
      err.code = 'PROVIDER_NOT_ENABLED';
      throw err;
    }

    const transactionId = mandate.nach_txn_id || mandate.mandate_request_id;
    if (!transactionId) throw new Error('Mandate transaction ID is missing');
    const merchantTxnId = `EBDR${repaymentId}`.slice(0, 40);

    const breakdown = await this.buildDebitBreakdown(repayment, mandate);
    // Cap / status checks first; in-flight check only if we are not recovering an existing EBDR.
    await this.validateDebitEligibility(repayment, mandate, breakdown, {
      skipInFlightCheck: true,
      settings,
    });

    const {
      debitAmount,
      penaltyAmount,
      regularAmount,
      paidSoFar,
      mandateMax,
      remainingCapacity,
    } = breakdown;

    // Use EMI due_date (not tomorrow) so T+2 early initiation still debits on due day.
    const presentmentDate = easebuzzAutoCollectService.resolvePresentmentDate(
      repayment.due_date
    );

    // 1. Direct O(1) retrieve to recover prior accepted debit if network had timed out
    let existing = null;
    try {
      const prior = await easebuzzAutoCollectService.retrieveDebit(merchantTxnId);
      if (prior?.data || prior?.id) existing = prior?.data || prior;
    } catch (_) {}

    if (!existing) {
      await this.validateDebitEligibility(repayment, mandate, breakdown, {
        skipInFlightCheck: false,
        settings,
      });
    }

    const mandateType = String(mandate.mandate_type || 'ENACH').toUpperCase();
    let result;
    try {
      result = existing
        ? { success: true, data: existing, recovered: true }
        : await easebuzzAutoCollectService.initiateDebit({
            transactionId,
            merchantRequestNumber: merchantTxnId,
            amount: debitAmount,
            mandateType,
            presentmentDate,
          });
    } catch (presentErr) {
      try {
        const eventService = require('../../../services/audit/eventService');
        await eventService.recordEvent({
          eventType: 'ENACH_PRESENTMENT_FAILED',
          targetTable: TABLES.REPAYMENTS,
          targetId: repaymentId,
          userId: repayment.user_id,
          adminId: options.adminId || null,
          payload: {
            merchantTxnId,
            initiationMode,
            error: presentErr.message,
            dueDate: repayment.due_date,
            debitAmount,
          },
        });
      } catch (_) {}
      throw presentErr;
    }

    const debitId = result.data?.id || result.request_id || merchantTxnId;

    try {
      const txnRow = {
        provider: 'easebuzz',
        txn_type: 'auto_debit',
        loan_application_id: repayment.loan_application_id,
        repayment_id: repaymentId,
        user_id: repayment.user_id,
        merchant_txnid: merchantTxnId,
        easebuzz_id: debitId,
        amount: debitAmount,
        status: 'initiated',
        request_payload: JSON.stringify(result.raw || result),
        created_at: getDbTimestamp(),
        updated_at: getDbTimestamp(),
      };
      try {
        txnRow.initiated_by = initiatedBy;
        txnRow.initiation_mode = initiationMode;
        txnRow.presentment_lifecycle = existing ? 'accepted' : 'submitted';
        await db.insert(TABLES.PAYMENT_TRANSACTIONS, txnRow);
      } catch (colErr) {
        if (
          String(colErr.message || '').includes('initiated_by') ||
          String(colErr.message || '').includes('initiation_mode') ||
          String(colErr.message || '').includes('presentment_lifecycle')
        ) {
          delete txnRow.initiated_by;
          delete txnRow.initiation_mode;
          delete txnRow.presentment_lifecycle;
          await db.insert(TABLES.PAYMENT_TRANSACTIONS, txnRow);
        } else {
          throw colErr;
        }
      }
    } catch (insErr) {
      console.warn('[MandateService] payment txn insert skipped:', insErr.message);
    }

    const repayUpdate = {
      payment_gateway: 'easebuzz',
      transaction_id: merchantTxnId,
      gateway_response: JSON.stringify({
        easebuzz_debit_id: debitId,
        presentedAt: presentmentDate,
        expectedDebitDate: presentmentDate,
        transactionId,
        merchantRequestNumber: merchantTxnId,
        initiationMode,
        initiatedBy,
        response: result,
        penaltyAmount,
        regularAmount,
        paidSoFar,
        mandateMax,
      }),
    };
    try {
      repayUpdate.easebuzz_debit_id = debitId;
      await db.update(TABLES.REPAYMENTS, repayUpdate, 'id = ?', [repaymentId]);
    } catch (updErr) {
      delete repayUpdate.easebuzz_debit_id;
      await db.update(TABLES.REPAYMENTS, repayUpdate, 'id = ?', [repaymentId]);
    }

    try {
      const eventService = require('../../../services/audit/eventService');
      await eventService.recordEvent({
        eventType: 'ENACH_PRESENTMENT_INITIATED',
        targetTable: TABLES.REPAYMENTS,
        targetId: repaymentId,
        userId: repayment.user_id,
        adminId: options.adminId || null,
        payload: {
          merchantTxnId,
          debitId,
          initiationMode,
          initiatedBy,
          dueDate: repayment.due_date,
          expectedDebitDate: presentmentDate,
          debitAmount,
          recovered: Boolean(result.recovered),
        },
      });
    } catch (_) {}

    if (result.mock && config.easebuzzAutoCollectMockMode) {
      await this.settleDebitIfComplete(repaymentId, debitId);
    }

    return {
      success: true,
      debitId,
      merchantTxnId,
      expectedDebitDate: presentmentDate,
      presentmentDate,
      initiationMode,
      result,
      regularAmount,
      penaltyAmount,
      paidSoFar,
      debitAmount,
      mandateMax,
      remainingCapacity,
      breakdown,
    };
  }

  /**
   * Cancel / void a pending eNACH presentment for one EMI.
   * Tries Easebuzz cancel when configured; otherwise supports forceLocalVoid for ops.
   * Does NOT revoke the mandate/UMRN.
   */
  async cancelPresentment(repaymentId, options = {}) {
    const {
      adminId = null,
      reason = null,
      source = 'manual',
      forceLocalVoid = false,
      confirmPastPresentmentDate = false,
    } = options;

    const repayment = await db.select(TABLES.REPAYMENTS, '*', 'id = ?', [repaymentId]);
    if (!repayment) {
      const err = new Error('Repayment not found');
      err.code = 'NOT_FOUND';
      throw err;
    }

    const mrn = String(repayment.transaction_id || '');
    if (!mrn.startsWith('EBDR')) {
      const err = new Error('No eNACH presentment (EBDR) found on this EMI.');
      err.code = 'NO_PRESENTMENT';
      throw err;
    }

    let gw = {};
    try {
      gw =
        typeof repayment.gateway_response === 'string'
          ? JSON.parse(repayment.gateway_response || '{}')
          : repayment.gateway_response || {};
    } catch (_) {
      gw = {};
    }

    if (gw.cancelledAt || gw.localVoid || gw.presentmentCancelled) {
      return {
        success: true,
        alreadyCancelled: true,
        repaymentId: Number(repaymentId),
        merchantTxnId: mrn,
        providerCancelled: Boolean(gw.providerCancelled),
        localVoid: Boolean(gw.localVoid || !gw.providerCancelled),
        message: 'Presentment already marked cancelled/void locally.',
      };
    }

    const { indiaTodayISO } = require('../../../utils/date/indiaCalendar');
    const presentmentDate = String(gw.expectedDebitDate || gw.presentedAt || '').slice(0, 10);
    const today = indiaTodayISO();
    if (presentmentDate && presentmentDate <= today && !confirmPastPresentmentDate && !forceLocalVoid) {
      const err = new Error(
        `Presentment date ${presentmentDate} has started or passed. Confirm with confirmPastPresentmentDate / forceLocalVoid — bank may still debit.`
      );
      err.code = 'PRESENTMENT_DATE_REACHED';
      err.presentmentDate = presentmentDate;
      throw err;
    }

    const debitId = repayment.easebuzz_debit_id || gw.easebuzz_debit_id || mrn;
    const providerResult = await easebuzzAutoCollectService.cancelDebitPresentment({
      debitIdOrMrn: debitId,
      merchantRequestNumber: mrn,
      reason,
    });

    const providerCancelled = providerResult.cancelled === true;
    const applyLocal =
      providerCancelled || forceLocalVoid === true || options.autoLocalVoidOnUnsupported === true;

    if (!applyLocal) {
      try {
        const eventService = require('../../../services/audit/eventService');
        await eventService.recordEvent({
          eventType: 'ENACH_PRESENTMENT_CANCEL_FAILED',
          targetTable: TABLES.REPAYMENTS,
          targetId: repaymentId,
          userId: repayment.user_id,
          adminId,
          payload: {
            merchantTxnId: mrn,
            reason,
            source,
            providerResult,
          },
        });
      } catch (_) {}

      try {
        const enachCollectionAlertService = require('./enachCollectionAlertService');
        await enachCollectionAlertService.raiseDuplicatePaymentRisk(repayment, {
          adminId,
          source: source || 'cancel_failed',
          amount: Number(repayment.amount || 0),
          notes:
            `Presentment cancel not confirmed by provider for ${mrn}. ` +
            `${providerResult.message || ''} Bank may still debit on ${presentmentDate || 'scheduled date'}. ` +
            'Use forceLocalVoid after ops acknowledgment, and ledger adjustment if over-collected.',
        });
      } catch (_) {}

      return {
        success: false,
        repaymentId: Number(repaymentId),
        merchantTxnId: mrn,
        providerCancelled: false,
        providerSupported: providerResult.providerSupported,
        localVoid: false,
        presentmentDate: presentmentDate || null,
        message: providerResult.message,
        providerResult,
        bankMayStillDebit: true,
      };
    }

    const now = getDbTimestamp();
    const nextGw = {
      ...gw,
      cancelledAt: now,
      cancelReason: reason || null,
      cancelSource: source,
      cancelledBy: adminId || null,
      presentmentCancelled: true,
      providerCancelled,
      localVoid: !providerCancelled,
      cancelStatus: providerCancelled ? 'cancelled' : 'voided',
      providerCancelResponse: providerResult,
      details: {
        ...(gw.details || {}),
        status: providerCancelled ? 'cancelled' : 'cancelled',
      },
    };

    await db.update(
      TABLES.REPAYMENTS,
      {
        gateway_response: JSON.stringify(nextGw),
        // Keep EBDR id for audit, but failed/cancelled marker lets eligibility reopen if still due
        updated_at: now,
      },
      'id = ?',
      [repaymentId]
    );

    try {
      const txnPatch = {
        status: 'cancelled',
        updated_at: now,
        webhook_payload: JSON.stringify(providerResult),
      };
      try {
        txnPatch.presentment_lifecycle = providerCancelled ? 'cancelled' : 'cancelled_local_void';
        await db.update(
          TABLES.PAYMENT_TRANSACTIONS,
          txnPatch,
          'merchant_txnid = ? OR repayment_id = ?',
          [mrn, repaymentId]
        );
      } catch (colErr) {
        delete txnPatch.presentment_lifecycle;
        await db.update(
          TABLES.PAYMENT_TRANSACTIONS,
          txnPatch,
          'merchant_txnid = ? OR repayment_id = ?',
          [mrn, repaymentId]
        );
      }
    } catch (_) {}

    // If EMI still unpaid and we voided, clear EBDR marker so a fresh present can be created later if needed.
    // If already paid (preclosure), keep EBDR for audit trail.
    if (String(repayment.status || '').toLowerCase() !== 'paid' && (providerCancelled || forceLocalVoid)) {
      try {
        await db.update(
          TABLES.REPAYMENTS,
          {
            // Soft-clear active presentment marker while retaining history in gateway_response
            transaction_id: `${mrn}_CANCELLED`,
            payment_gateway: 'easebuzz',
            updated_at: now,
          },
          'id = ?',
          [repaymentId]
        );
      } catch (_) {}
    }

    try {
      const eventService = require('../../../services/audit/eventService');
      await eventService.recordEvent({
        eventType: 'ENACH_PRESENTMENT_CANCELLED',
        targetTable: TABLES.REPAYMENTS,
        targetId: repaymentId,
        userId: repayment.user_id,
        adminId,
        payload: {
          merchantTxnId: mrn,
          reason,
          source,
          providerCancelled,
          localVoid: !providerCancelled,
          presentmentDate,
          bankMayStillDebit: !providerCancelled,
        },
      });
    } catch (_) {}

    try {
      const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
      clearApplicationDetailCache(repayment.loan_application_id);
    } catch (_) {}

    return {
      success: true,
      repaymentId: Number(repaymentId),
      merchantTxnId: mrn,
      providerCancelled,
      providerSupported: providerResult.providerSupported !== false,
      localVoid: !providerCancelled,
      presentmentDate: presentmentDate || null,
      bankMayStillDebit: !providerCancelled,
      message: providerCancelled
        ? 'Presentment cancelled with provider confirmation.'
        : 'Local void applied. Provider did not confirm cancel — bank may still debit; monitor and refund/adjust if needed.',
      providerResult,
    };
  }

  async bulkCancelPresentments(items = [], options = {}) {
    const list = Array.isArray(items) ? items : [];
    const results = { total: list.length, success: 0, failed: 0, details: [] };
    for (const item of list) {
      const repaymentId = item?.repaymentId || item?.repayment_id || item;
      try {
        const out = await this.cancelPresentment(Number(repaymentId), {
          ...options,
          reason: item?.reason || options.reason,
        });
        if (out.success) results.success += 1;
        else results.failed += 1;
        results.details.push(out);
      } catch (err) {
        results.failed += 1;
        results.details.push({
          success: false,
          repaymentId: Number(repaymentId) || null,
          message: err.message,
          code: err.code || null,
        });
      }
    }
    return results;
  }

  /**
   * Cancel all open EBDR presentments on a loan (preclosure / full pay-off).
   */
  async cancelOpenPresentmentsForLoan(loanApplicationId, options = {}) {
    const rows = await db.queryAll(
      `SELECT id FROM ${TABLES.REPAYMENTS}
       WHERE loan_application_id = ?
         AND transaction_id LIKE 'EBDR%'
         AND transaction_id NOT LIKE '%_CANCELLED'
       ORDER BY id ASC`,
      [loanApplicationId]
    );
    const ids = (rows || []).map((r) => r.id);
    if (!ids.length) {
      return { total: 0, success: 0, failed: 0, details: [], skipped: true };
    }
    return this.bulkCancelPresentments(ids, {
      ...options,
      autoLocalVoidOnUnsupported: options.autoLocalVoidOnUnsupported !== false,
      forceLocalVoid: options.forceLocalVoid === true,
      source: options.source || 'preclosure',
    });
  }

  async _settleRazorpayDebitIfComplete(repayment, repaymentId, debitId = null) {
    let paymentId = debitId || repayment.razorpay_payment_id;
    let penaltyRecorded = undefined;
    if (repayment.gateway_response) {
      try {
        const raw =
          typeof repayment.gateway_response === 'string'
            ? JSON.parse(repayment.gateway_response)
            : repayment.gateway_response;
        paymentId = paymentId || raw?.payment?.id || raw?.payment?.razorpay_payment_id;
        penaltyRecorded = raw?.penaltyAmount;
      } catch (_) {
        /* ignore */
      }
    }
    if (!paymentId) return { settled: false, reason: 'no_payment_id' };

    const payment = await razorpayMandateService.fetchPayment(paymentId);
    const state = String(payment?.status || '').toLowerCase();

    if (['failed', 'cancelled', 'canceled'].includes(state)) {
      await db.update(
        TABLES.REPAYMENTS,
        {
          gateway_response: JSON.stringify({ razorpay_payment_id: paymentId, payment }),
        },
        'id = ?',
        [repaymentId]
      );
      return { settled: false, reason: 'failed', state };
    }

    if (state !== 'captured') {
      return { settled: false, reason: 'pending', state };
    }

    const { verifyRepaymentPaid } = require('../../loan/services/repayment/repaymentVerificationService');
    await verifyRepaymentPaid(repaymentId, 1, {
      utrNumber: payment.acquirer_data?.bank_transaction_id || paymentId,
      paymentMode: 'razorpay_enach',
      paymentDate: getDbTimestamp(),
      penaltyAmount: penaltyRecorded,
    });

    try {
      await db.update(
        TABLES.PAYMENT_TRANSACTIONS,
        {
          status: 'success',
          razorpay_payment_id: paymentId,
          webhook_payload: JSON.stringify(payment),
          updated_at: getDbTimestamp(),
        },
        'merchant_txnid = ?',
        [repayment.transaction_id]
      );
    } catch (_) {
      /* optional */
    }

    return { settled: true, debitId: paymentId, state };
  }

  /**
   * Poll provider presentment status and credit EMI only after confirmed success.
   */
  async settleDebitIfComplete(repaymentId, debitId = null) {
    const repayment = await db.select(TABLES.REPAYMENTS, '*', 'id = ?', [repaymentId]);
    if (!repayment) return { settled: false, reason: 'not_found' };
    if (repayment.status === 'paid') return { settled: false, reason: 'already_paid' };

    if (String(repayment.payment_gateway || '').toLowerCase() === 'razorpay') {
      return this._settleRazorpayDebitIfComplete(repayment, repaymentId, debitId);
    }

    try {
      const { presentmentLooksFailed } = require('./enachEligibilityService');
      if (presentmentLooksFailed(repayment) || String(repayment.transaction_id || '').includes('_CANCELLED')) {
        return { settled: false, reason: 'cancelled_locally' };
      }
    } catch (_) {}

    let resolvedDebitId = debitId || repayment.easebuzz_debit_id;
    let merchantRequestNumber = repayment.transaction_id;
    let penaltyRecorded = undefined;
    if (!resolvedDebitId && repayment.gateway_response) {
      try {
        const raw =
          typeof repayment.gateway_response === 'string'
            ? JSON.parse(repayment.gateway_response)
            : repayment.gateway_response;
        resolvedDebitId = raw?.easebuzz_debit_id || resolvedDebitId;
        merchantRequestNumber = raw?.merchantRequestNumber || merchantRequestNumber;
        penaltyRecorded = raw?.penaltyAmount;
      } catch (_) {
        /* ignore */
      }
    }
    if (!merchantRequestNumber) return { settled: false, reason: 'no_request_number' };

    // 1. Direct O(1) lookup first (avoids N+1 and date range guessing)
    let item = null;
    let queryResponse = null;
    try {
      const direct = await easebuzzAutoCollectService.retrieveDebit(merchantRequestNumber);
      if (direct?.data || direct?.id) {
        item = direct.data || direct;
        queryResponse = direct;
      }
    } catch (directErr) {
      // 2. Fallback to listDebits
      let presentmentCreatedAt = repayment.created_at || repayment.due_date;
      if (repayment.gateway_response) {
        try {
          const raw = typeof repayment.gateway_response === 'string' ? JSON.parse(repayment.gateway_response) : repayment.gateway_response;
          presentmentCreatedAt = raw?.presentedAt || presentmentCreatedAt;
        } catch (_) {}
      }
      const createdAt = moment(presentmentCreatedAt || undefined).format('YYYY-MM-DD');
      const details = await easebuzzAutoCollectService.listDebits({ createdAt, merchantRequestNumber });
      const entries = Array.isArray(details) ? details : (details.results || details.data?.results || []);
      item = entries.find((entry) => entry.merchant_request_number === merchantRequestNumber) || entries[0];
      queryResponse = details;
    }

    const state = String(item?.status || '').toLowerCase();
    if (!item) return { settled: false, reason: 'pending', state: 'not_found' };

    if (['failure', 'failed', 'rejected', 'cancelled'].includes(state)) {
      await db.update(
        TABLES.REPAYMENTS,
        {
          gateway_response: JSON.stringify({ easebuzz_debit_id: resolvedDebitId, merchantRequestNumber, details: item }),
        },
        'id = ?',
        [repaymentId]
      );
      return { settled: false, reason: 'failed', state };
    }

    if (!['success', 'successful', 'completed'].includes(state)) {
      return { settled: false, reason: 'pending', state };
    }

    const { verifyRepaymentPaid } = require('../../loan/services/repayment/repaymentVerificationService');
    await verifyRepaymentPaid(repaymentId, 1, {
      utrNumber: item.bank_reference_number || item.transaction_reference_number || resolvedDebitId,
      paymentMode: 'easebuzz_enach',
      paymentDate: getDbTimestamp(),
      penaltyAmount: penaltyRecorded,
    });

    try {
      const settlePatch = {
        status: 'success',
        webhook_payload: JSON.stringify(queryResponse || item),
        updated_at: getDbTimestamp(),
      };
      try {
        settlePatch.presentment_lifecycle = 'successfully_debited';
        await db.update(
          TABLES.PAYMENT_TRANSACTIONS,
          settlePatch,
          'merchant_txnid = ?',
          [repayment.transaction_id]
        );
      } catch (colErr) {
        delete settlePatch.presentment_lifecycle;
        await db.update(
          TABLES.PAYMENT_TRANSACTIONS,
          settlePatch,
          'merchant_txnid = ?',
          [repayment.transaction_id]
        );
      }
    } catch (_) {
      /* optional */
    }

    try {
      const eventService = require('../../../services/audit/eventService');
      await eventService.recordEvent({
        eventType: 'ENACH_PRESENTMENT_SETTLED',
        targetTable: TABLES.REPAYMENTS,
        targetId: repaymentId,
        userId: repayment.user_id,
        payload: {
          debitId: resolvedDebitId,
          merchantRequestNumber,
          state,
        },
      });
    } catch (_) {}

    return { settled: true, debitId: resolvedDebitId, state };
  }

  async _recordMandateSyncFailure(mandate, error) {
    const attempt = Math.max(0, Number(mandate.status_sync_attempts) || 0) + 1;
    const retryMinutes = Math.min(60, 2 ** Math.min(attempt, 6));
    const now = moment();
    await db.update(
      TABLES.MANDATE_REGISTRATIONS,
      {
        status_sync_attempts: attempt,
        last_status_sync_at: now.format('YYYY-MM-DD HH:mm:ss'),
        next_status_sync_at: now.clone().add(retryMinutes, 'minutes').format('YYYY-MM-DD HH:mm:ss'),
        last_status_sync_error: String(error?.message || error || 'Status not confirmed').slice(0, 1000),
      },
      'id = ?',
      [mandate.id]
    ).catch((dbErr) => console.error('[MandateService] Failed to record sync retry:', dbErr.message));
  }

  async _applyProviderMandateStatus(mandate, providerRecord, status) {
    const transactionId = mandate.nach_txn_id || mandate.mandate_request_id || mandate.access_key;
    const now = getDbTimestamp();
    const umrn = providerRecord?.umrn || providerRecord?.UMRN || providerRecord?.umrNo || null;

    // A delayed callback/status response must not undo a registration already confirmed.
    if (String(mandate.status || '').toLowerCase() === 'registered' && status !== 'registered') return mandate;

    if (status === 'registered') {
      await this.handleMandateCompletion(transactionId, {
        ...providerRecord,
        status: providerRecord?.status || providerRecord?.state || 'registered',
        umrn: umrn || mandate.umrn,
        nachId: transactionId,
        MandateDetails: providerRecord,
      });
      const updateData = {
        status: 'registered',
        provider_response: JSON.stringify(providerRecord),
        updated_at: now,
        status_sync_attempts: 0,
        last_status_sync_at: now,
        next_status_sync_at: null,
        last_status_sync_error: null,
      };
      if (umrn) updateData.umrn = umrn;
      const providerMandateId = providerRecord?.mandate_id || providerRecord?.id;
      if (String(mandate.provider || '').toLowerCase() === 'razorpay') {
        if (providerMandateId) updateData.razorpay_token_id = String(providerMandateId);
        if (providerRecord?.customer_id) updateData.razorpay_customer_id = String(providerRecord.customer_id);
      } else if (providerMandateId) {
        updateData.easebuzz_mandate_id = String(providerMandateId);
      }
      try {
        await db.update(TABLES.MANDATE_REGISTRATIONS, updateData, 'id = ?', [mandate.id]);
      } catch (updErr) {
        delete updateData.razorpay_token_id;
        delete updateData.razorpay_customer_id;
        await db.update(TABLES.MANDATE_REGISTRATIONS, updateData, 'id = ?', [mandate.id]);
      }
      return this.getMandateByApplication(mandate.loan_application_id);
    }

    if (status === 'failed') {
      await this.handleMandateFailure(transactionId, {
        ...providerRecord,
        status: providerRecord?.status || providerRecord?.state || 'failed',
        reasonDesc: providerRecord?.response_meta?.description || providerRecord?.reason || providerRecord?.sub_status || status,
        nachId: transactionId,
      });
      await db.update(TABLES.MANDATE_REGISTRATIONS, {
        status_sync_attempts: 0,
        last_status_sync_at: now,
        next_status_sync_at: null,
        last_status_sync_error: null,
      }, 'id = ?', [mandate.id]);
      return this.getMandateByApplication(mandate.loan_application_id);
    }

    const providerResponse = JSON.stringify(providerRecord);
    await db.update(
      TABLES.MANDATE_REGISTRATIONS,
      {
        status: 'pending',
        provider_response: providerResponse,
        updated_at: now,
        status_sync_attempts: 0,
        last_status_sync_at: now,
        next_status_sync_at: moment().add(5, 'minutes').format('YYYY-MM-DD HH:mm:ss'),
        last_status_sync_error: null,
      },
      'id = ? AND status <> ?',
      [mandate.id, 'registered']
    );
    await db.update(
      TABLES.LOAN_APPLICATIONS,
      { mandate_status: 'pending', updated_at: now },
      'id = ? AND (mandate_status IS NULL OR mandate_status <> ?)',
      [mandate.loan_application_id, 'registered']
    );
    return this.getMandateByApplication(mandate.loan_application_id);
  }

  async applyProviderMandateStatus(mandate, providerRecord) {
    if (!mandate) return null;
    const status = mandateStatusFromProvider(providerRecord);
    if (!status) return null;
    return this._applyProviderMandateStatus(mandate, providerRecord, status);
  }

  async _refreshRazorpayMandateStatus(mandate) {
    let token = null;
    let tokenId = mandate.razorpay_token_id || null;

    if (!tokenId && mandate.provider_response) {
      try {
        const raw =
          typeof mandate.provider_response === 'string'
            ? JSON.parse(mandate.provider_response)
            : mandate.provider_response;
        tokenId =
          raw?.token_id ||
          raw?.token?.id ||
          raw?.linkResponse?.token_id ||
          raw?.razorpay_token_id ||
          null;
      } catch (_) {
        /* ignore */
      }
    }

    try {
      if (tokenId && mandate.razorpay_customer_id) {
        try {
          token = await razorpayMandateService.fetchToken(tokenId, mandate.razorpay_customer_id);
        } catch (tokenErr) {
          const list = await razorpayMandateService.fetchCustomerTokens(mandate.razorpay_customer_id);
          const items = Array.isArray(list?.items) ? list.items : Array.isArray(list) ? list : [];
          token =
            items.find((t) => t?.id === tokenId) ||
            items.find((t) => razorpayMandateService.normalizeTokenStatus(t) === 'registered') ||
            items[0] ||
            null;
          tokenId = token?.id || tokenId;
          if (!token) throw tokenErr;
        }
      } else if (mandate.razorpay_customer_id) {
        const list = await razorpayMandateService.fetchCustomerTokens(mandate.razorpay_customer_id);
        const items = Array.isArray(list?.items) ? list.items : Array.isArray(list) ? list : [];
        // Prefer confirmed/active tokens so a successful Razorpay registration is not skipped.
        token =
          items.find((t) => {
            const mapped = razorpayMandateService.normalizeTokenStatus(t);
            return mapped === 'registered';
          }) ||
          items[0] ||
          null;
        tokenId = token?.id || tokenId;
      } else if (tokenId) {
        const err = new Error(
          `Razorpay mandate ${mandate.nach_txn_id || mandate.mandate_request_id} is missing razorpay_customer_id; cannot verify token ${tokenId}.`
        );
        err.statusCode = 400;
        throw err;
      }
    } catch (error) {
      await this._recordMandateSyncFailure(mandate, error);
      throw error;
    }

    if (!token) {
      const error = new Error(
        `Razorpay token not available yet for mandate ${mandate.nach_txn_id || mandate.mandate_request_id}`
      );
      await this._recordMandateSyncFailure(mandate, error);
      throw error;
    }

    const status = razorpayMandateService.normalizeTokenStatus(token);
    if (!status) {
      const error = new Error(`Razorpay token status could not be mapped for ${tokenId || token.id}`);
      await this._recordMandateSyncFailure(mandate, error);
      throw error;
    }

    if (token.id || tokenId) {
      try {
        await db.update(
          TABLES.MANDATE_REGISTRATIONS,
          {
            razorpay_token_id: token.id || tokenId,
            razorpay_customer_id: mandate.razorpay_customer_id || token.customer_id || null,
            updated_at: getDbTimestamp(),
          },
          'id = ?',
          [mandate.id]
        );
      } catch (_) {
        /* columns may be pending migration */
      }
    }

    const umrn = token.bank_details?.beneficiary_name
      ? null
      : token.bank_account?.account_number || token.token_details?.umrn || token.umrn || null;

    try {
      return await this._applyProviderMandateStatus(
        { ...mandate, razorpay_token_id: token.id || tokenId },
        {
          ...token,
          status: status === 'registered' ? 'confirmed' : status === 'failed' ? 'rejected' : 'pending',
          umrn: umrn || mandate.umrn,
          mandate_id: token.id || tokenId,
        },
        status
      );
    } catch (error) {
      await this._recordMandateSyncFailure(mandate, error);
      throw error;
    }
  }

  /** Verify against provider; return only a provider-confirmed status. */
  async refreshMandateStatus(applicationId) {
    const mandate = await this.getMandateByApplication(applicationId);
    if (!mandate) return null;

    if (String(mandate.provider || '').toLowerCase() === 'razorpay') {
      return this._refreshRazorpayMandateStatus(mandate);
    }

    const nachId = mandate.nach_txn_id || mandate.mandate_request_id || mandate.access_key;
    if (!nachId) return mandate;

    let record = null;
    let directError = null;
    try {
      const direct = await easebuzzAutoCollectService.retrieveMandate(nachId);
      const directRecords = extractMandateRecords(direct);
      record = directRecords.find((entry) =>
        [entry.transaction_id, entry.merchant_transaction_id, entry.mandate_request_id, entry.id, entry.mandate_id]
          .some((id) => [nachId, mandate.easebuzz_mandate_id].some((expected) => expected && String(id || '') === String(expected)))
      ) || null;
    } catch (error) {
      directError = error;
    }

    let status = mandateStatusFromProvider(record);
    if (!status) {
      try {
        const details = await easebuzzAutoCollectService.listMandates({
          createdAt: moment(mandate.created_at).format('YYYY-MM-DD'),
          transactionId: nachId,
          umrn: mandate.umrn || '',
        });
        const entries = extractMandateRecords(details);
        record = entries.find((entry) =>
          [entry.transaction_id, entry.merchant_transaction_id, entry.mandate_request_id, entry.id, entry.mandate_id]
            .some((id) => String(id || '') === String(nachId)) ||
          (mandate.umrn && String(entry.umrn || entry.UMRN || '') === String(mandate.umrn))
        ) || null;
        status = mandateStatusFromProvider(record);
      } catch (listError) {
        const error = new Error(`Easebuzz mandate status could not be confirmed: ${listError.message || listError}`);
        error.cause = listError;
        await this._recordMandateSyncFailure(mandate, error);
        throw error;
      }
    }

    if (!record || !status) {
      const detail = directError?.message ? ` Direct lookup: ${directError.message}.` : '';
      const error = new Error(`Easebuzz returned no matching confirmed mandate status for ${nachId}.${detail}`);
      await this._recordMandateSyncFailure(mandate, error);
      throw error;
    }

    try {
      return await this._applyProviderMandateStatus(mandate, record, status);
    } catch (error) {
      await this._recordMandateSyncFailure(mandate, error);
      throw error;
    }
  }
}

module.exports = new MandateService();
