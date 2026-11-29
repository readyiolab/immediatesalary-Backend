const express = require('express');
const router = express.Router();
const creditDecisionService = require('../services/creditDecisionService');
const { authenticate, adminOnly } = require('../../../middleware/authMiddleware');
const {
  initRequestPhaseTiming,
  timedMiddleware,
} = require('../../../middleware/requestPhaseTiming');
const { cacheMiddleware, clearCache } = require('../../../middleware/cacheMiddleware');
const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const {
  loadApplicantBundle,
} = require('../../../services/credit/digitapCreditAnalyticsService');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');

const timedAuth = timedMiddleware('authMs', authenticate);
const timedAdmin = timedMiddleware('authMs', adminOnly);

router.use(initRequestPhaseTiming);

const webhookHits = new Map();
function rateLimitWebhook(req, res, next) {
  const ip = req.ip || req.connection?.remoteAddress || 'unknown';
  const now = Date.now();
  const windowMs = 60_000;
  const max = 60;
  const entry = webhookHits.get(ip) || { count: 0, start: now };
  if (now - entry.start > windowMs) {
    entry.count = 0;
    entry.start = now;
  }
  entry.count += 1;
  webhookHits.set(ip, entry);
  if (entry.count > max) {
    return res.status(429).json({ status: 0, message: 'Too many webhook requests' });
  }
  // Body size soft-guard
  const len = Number(req.headers['content-length'] || 0);
  if (len > 256 * 1024) {
    return res.status(413).json({ status: 0, message: 'Webhook payload too large' });
  }
  next();
}

async function auditReportAccess(req, applicationRef, action) {
  try {
    console.info(
      `[CreditDecisionAudit] ${action} app=${applicationRef} admin=${req.user?.id || req.admin?.id || 'n/a'} ip=${req.ip || ''}`
    );
  } catch {
    /* ignore */
  }
}

/**
 * @route GET /api/v1/credit-decision/aa/config
 * Global AA live/diagnostic status (admin).
 */
router.get('/aa/config', timedAuth, timedAdmin, async (req, res) => {
  try {
    const data = creditDecisionService.getAaConfigStatus();
    res.json({ status: 1, data });
  } catch (error) {
    res.status(500).json({ status: 0, message: error.message });
  }
});

/**
 * @route POST /api/v1/credit-decision/aa/webhook
 * Digitap TRANSACTION_COMPLETE callback — public HTTPS, no JWT.
 * Register with Digitap: https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook
 */
router.post('/aa/webhook', rateLimitWebhook, async (req, res) => {
  try {
    const result = await creditDecisionService.handleAaWebhook({
      headers: req.headers,
      body: req.body || {},
    });

    if (result.resume && result.session?.loan_application_id) {
      db.select(TABLES.LOAN_APPLICATIONS, 'lead_id, loan_account_number', 'id = ?', [
        result.session.loan_application_id,
      ])
        .then((app) => {
          const ref = app?.lead_id || app?.loan_account_number;
          if (ref) {
            console.log(`[AA Webhook] Auto-resuming credit decision for ${ref}`);
            creditDecisionService
              .resumeCreditDecisionForRef(ref)
              .catch((err) => {
                console.error(
                  `[AA Webhook] Auto-resume failed for ${ref}:`,
                  err.message
                );
              });
          }
        })
        .catch((dbErr) => {
          console.error('[AA Webhook] Failed to resolve application for auto-resume:', dbErr.message);
        });
    }

    res.json({
      status: 1,
      received: true,
      duplicate: Boolean(result.duplicate),
      sessionId: result.session?.id || null,
    });
  } catch (error) {
    console.error('AA Webhook Error:', error);
    res.status(500).json({ status: 0, message: error.message });
  }
});

/**
 * @route GET /api/v1/credit-decision/:applicationRef/latest
 */
router.get('/:applicationRef/latest', timedAuth, timedAdmin, async (req, res) => {
  try {
    const view = String(req.query.view || 'detail').toLowerCase() === 'summary' ? 'summary' : 'detail';
    const data = await creditDecisionService.getLatestCreditRunForRef(req.params.applicationRef, { view });
    // Attach hosted URL from live AA session when awaiting consent
    if (data?.awaitingAaConsent || data?.finalVerdict === 'AWAITING_AA_CONSENT') {
      try {
        const aa = await creditDecisionService.getAaStatusForRef(req.params.applicationRef);
        data.hostedUrl = aa.hostedUrl || data.hostedUrl || null;
        data.aaConsentStatus = aa.status || data.aaConsentStatus;
      } catch {
        /* ignore */
      }
    }
    res.json({ status: 1, data });
  } catch (error) {
    console.error('Credit Decision Latest Error:', error);
    const status = error.message?.includes('not found') ? 404 : 500;
    res.status(status).json({ status: 0, message: error.message || 'Failed to load credit decision' });
  }
});

/**
 * @route POST /api/v1/credit-decision/:applicationRef
 */
/**
 * @route GET /api/v1/credit-decision/:applicationRef/applicant-fields
 * Returns the pre-filled CRIF applicant fields resolved from DB for this application,
 * plus a `missing` array listing any required fields that are absent.
 * Used by the frontend to decide whether to show the missing-fields dialog before running.
 */
router.get('/:applicationRef/applicant-fields', timedAuth, timedAdmin, async (req, res) => {
  try {
    const applicationId = await resolveApplicationRef(req.params.applicationRef);
    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
    if (!application) return res.status(404).json({ status: 0, message: 'Application not found' });

    const { payloadBase } = await loadApplicantBundle(application.user_id);

    const required = ['mobile_no', 'first_name', 'last_name', 'pan', 'address', 'city', 'state', 'pincode', 'date_of_birth', 'email', 'gender'];
    const missing = required.filter((k) => !payloadBase[k]);

    return res.json({
      status: 1,
      data: { fields: payloadBase, missing, crifOtpRequired: false },
    });
  } catch (err) {
    return res.status(500).json({ status: 0, message: err.message || 'Failed to load applicant fields' });
  }
});

router.post('/:applicationRef', timedAuth, timedAdmin, async (req, res) => {
  try {
    // Accept optional staff-supplied overrides for missing CRIF fields (e.g. date_of_birth, gender)
    const allowedOverrides = [
      'mobile_no',
      'first_name',
      'last_name',
      'pan',
      'address',
      'city',
      'state',
      'pincode',
      'date_of_birth',
      'email',
      'gender',
    ];
    const crifOverrides = {};
    for (const k of allowedOverrides) {
      if (req.body?.[k] != null && req.body[k] !== '') crifOverrides[k] = req.body[k];
    }
    const forceCrif = req.body?.force === true || req.body?.forceCrif === true;
    const result = await creditDecisionService.runCreditDecisionForRef(req.params.applicationRef, {
      createdBy: req.user?.id || req.admin?.id || null,
      crifOverrides: Object.keys(crifOverrides).length > 0 ? crifOverrides : null,
      forceCrif,
    });
    const appId = req.params.applicationRef;
    clearApplicationDetailCache(appId);
    if (req.user?.id) clearCache(req.user.id).catch(() => {});
    res.json({ status: 1, data: result });
  } catch (error) {
    console.error('Credit Decision Error:', error);
    if (error.code === 'DIGITAP_CRIF_VALIDATION') {
      return res.status(400).json({
        status: 0,
        message: error.message || 'Digitap CRIF applicant incomplete',
        code: error.code,
        missing: Array.isArray(error.missing) ? error.missing : [],
      });
    }
    const status = error.message?.includes('not found') ? 404 : 500;
    res.status(status).json({ status: 0, message: error.message || 'Failed to run credit decision' });
  }
});

/**
 * @route POST /api/v1/credit-decision/:applicationRef/resume
 */
router.post('/:applicationRef/resume', timedAuth, timedAdmin, async (req, res) => {
  try {
    const result = await creditDecisionService.resumeCreditDecisionForRef(req.params.applicationRef, {
      createdBy: req.user?.id || req.admin?.id || null,
    });
    const appId = req.params.applicationRef;
    clearApplicationDetailCache(appId);
    if (req.user?.id) clearCache(req.user.id).catch(() => {});
    res.json({ status: 1, data: result });
  } catch (error) {
    console.error('Credit Decision Resume Error:', error);
    res.status(500).json({ status: 0, message: error.message || 'Failed to resume credit decision' });
  }
});

/**
 * @route GET /api/v1/credit-decision/:applicationRef/aa/status
 */
router.get('/:applicationRef/aa/status', timedAuth, timedAdmin, async (req, res) => {
  try {
    const force = ['1', 'true'].includes(String(req.query.force || '').toLowerCase());
    const data = await creditDecisionService.getAaStatusForRef(req.params.applicationRef, { force });
    res.json({ status: 1, data });
  } catch (error) {
    res.status(500).json({ status: 0, message: error.message });
  }
});

/**
 * @route POST /api/v1/credit-decision/:applicationRef/aa/initiate
 */
router.post('/:applicationRef/aa/initiate', timedAuth, timedAdmin, async (req, res) => {
  try {
    const result = await creditDecisionService.forceStartAaConsentForRef(req.params.applicationRef, {
      forceNew: req.body?.forceNew === true,
    });
    res.json({
      status: 1,
      data: result,
      message: result.reused
        ? 'Existing bank consent link returned'
        : 'Digitap bank consent link created',
    });
  } catch (error) {
    const status =
      error.code === 'AA_NOT_LIVE' ? 503 : error.code === 'DIGITAP_BANK_GENERATE' ? 502 : 500;
    res.status(status).json({
      status: 0,
      message: error.message,
      code: error.code || null,
      trace: {
        clientRefNum: error.clientRefNum || null,
        txnId: error.txnId || null,
        requestId: error.requestId || null,
      },
    });
  }
});

/**
 * @route POST /api/v1/credit-decision/:applicationRef/aa/resend-email
 */
router.post('/:applicationRef/aa/resend-email', timedAuth, timedAdmin, async (req, res) => {
  try {
    const data = await creditDecisionService.resendAaConsentEmailForRef(req.params.applicationRef);
    res.json({
      status: 1,
      data,
      message: data.emailSent ? 'AA consent email sent' : 'Email not sent',
    });
  } catch (error) {
    const status = error.message?.includes('No active AA') ? 404 : 500;
    res.status(status).json({ status: 0, message: error.message });
  }
});

/**
 * Masked CRIF summary for admin UI (cached 60s)
 */
router.get('/:applicationRef/bureau/summary', timedAuth, timedAdmin, cacheMiddleware(60), async (req, res) => {
  try {
    const data = await creditDecisionService.getCrifReportForRef(req.params.applicationRef);
    await auditReportAccess(req, req.params.applicationRef, 'VIEW_CRIF_SUMMARY');
    res.json({ status: 1, data });
  } catch (error) {
    res.status(500).json({ status: 0, message: error.message });
  }
});

/**
 * Slim CRIF identity variations for Fraud tab (no raw_report_json; cached 60s)
 */
router.get('/:applicationRef/bureau/identity', timedAuth, timedAdmin, cacheMiddleware(60), async (req, res) => {
  try {
    const data = await creditDecisionService.getCrifIdentityForRef(req.params.applicationRef);
    await auditReportAccess(req, req.params.applicationRef, 'VIEW_CRIF_IDENTITY');
    res.json({ status: 1, data });
  } catch (error) {
    res.status(500).json({ status: 0, message: error.message });
  }
});

/**
 * Full CRIF detail (tradelines, inquiries, demogs, trends, raw JSON) for admin CIBIL tab (cached 60s)
 */
router.get('/:applicationRef/bureau/detail', timedAuth, timedAdmin, cacheMiddleware(60), async (req, res) => {
  try {
    const data = await creditDecisionService.getCrifDetailForRef(req.params.applicationRef);
    await auditReportAccess(req, req.params.applicationRef, 'VIEW_CRIF_DETAIL');
    res.json({ status: 1, data });
  } catch (error) {
    res.status(500).json({ status: 0, message: error.message });
  }
});

/**
 * Short-lived signed URL for private CRIF PDF
 */
router.get('/:applicationRef/bureau/pdf/:reportId', timedAuth, timedAdmin, async (req, res) => {
  try {
    const data = await creditDecisionService.getCrifPdfUrlForRef(
      req.params.applicationRef,
      req.params.reportId
    );
    await auditReportAccess(req, req.params.applicationRef, 'VIEW_CRIF_PDF');
    res.json({ status: 1, data });
  } catch (error) {
    const code = error.code === 'CRIF_PDF_FORBIDDEN' ? 403 : error.code === 'CRIF_PDF_MISSING' ? 404 : 500;
    res.status(code).json({ status: 0, message: error.message });
  }
});

/**
 * Latest stored Vio CIBIL report for admin UI (does not pull live)
 */
router.get('/:applicationRef/cibil-report', timedAuth, timedAdmin, async (req, res) => {
  try {
    const data = await creditDecisionService.getVioCibilReportForRef(req.params.applicationRef);
    await auditReportAccess(req, req.params.applicationRef, 'VIEW_VIO_CIBIL');
    res.json({ status: 1, data });
  } catch (error) {
    const status = error.message?.includes('not found') ? 404 : 500;
    res.status(status).json({ status: 0, message: error.message });
  }
});

/**
 * Staff-triggered Vio CIBIL pull (required identity fields only; polls until complete)
 */
router.post('/:applicationRef/cibil-report', timedAuth, timedAdmin, async (req, res) => {
  try {
    const data = await creditDecisionService.fetchVioCibilReportForRef(req.params.applicationRef);
    await auditReportAccess(req, req.params.applicationRef, 'FETCH_VIO_CIBIL');
    res.json({ status: 1, data, message: 'CIBIL report fetched' });
  } catch (error) {
    const code = error.code || '';
    let status = 500;
    if (code === 'VIO_CIBIL_MISSING_FIELDS') status = 400;
    else if (code === 'VIO_CONFIG') status = 503;
    else if (code === 'VIO_CIBIL_FAILED' || code === 'VIO_CIBIL_TIMEOUT') status = 502;
    else if (error.message?.includes('not found')) status = 404;
    res.status(status).json({
      status: 0,
      message: error.message,
      code: code || undefined,
      missing: error.missing || undefined,
    });
  }
});

/**
 * Re-parse stored raw_json into score/tradelines — no Vio call, no bureau charge
 */
router.post('/:applicationRef/cibil-report/rebuild', timedAuth, timedAdmin, async (req, res) => {
  try {
    const data = await creditDecisionService.rebuildVioCibilReportForRef(req.params.applicationRef);
    await auditReportAccess(req, req.params.applicationRef, 'REBUILD_VIO_CIBIL');
    res.json({ status: 1, data, message: 'CIBIL report rebuilt from stored payload (no charge)' });
  } catch (error) {
    const code = error.code || '';
    let status = 500;
    if (code === 'VIO_CIBIL_NO_STORED' || code === 'VIO_CIBIL_NO_RAW') status = 404;
    else if (code === 'VIO_CIBIL_REBUILD_EMPTY') status = 422;
    else if (error.message?.includes('not found')) status = 404;
    res.status(status).json({
      status: 0,
      message: error.message,
      code: code || undefined,
    });
  }
});

/**
 * Redacted Bank Data JSON for admin UI (cached 60s)
 */
router.get('/:applicationRef/bank-data/report', timedAuth, timedAdmin, cacheMiddleware(60), async (req, res) => {
  try {
    const data = await creditDecisionService.getBankReportForRef(req.params.applicationRef);
    await auditReportAccess(req, req.params.applicationRef, 'VIEW_BANK_DATA_REPORT');
    res.json({ status: 1, data });
  } catch (error) {
    res.status(500).json({ status: 0, message: error.message });
  }
});

module.exports = router;
