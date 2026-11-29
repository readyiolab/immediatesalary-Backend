/**
 * Reloan starts only when the customer or a credit manager clicks Reloan.
 * A fresh Account Aggregator session is required. After the report arrives,
 * payday underwriting supplies amount, tenure and rate, and the draft is submitted once.
 */

const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { APPLICATION_STATUS, STEP_STATUS } = require('../../../../config/constants');
const { fetchActiveApplication } = require('../../../../utils/loan/loanQueryHelpers');
const loanService = require('./loanService');
const productService = require('../product/productService');
const { termsFromDecision } = require('./reloanTerms');

function httpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code || null;
  return err;
}

function clip(value, max = 500) {
  const text = String(value || '').trim();
  return text ? text.slice(0, max) : null;
}

async function latestClosedLoan(userId) {
  return db.query(
    `SELECT id, purpose, principal_amount, approved_amount, tenure_days
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE user_id = ? AND application_status = ?
     ORDER BY closed_at DESC, id DESC
     LIMIT 1`,
    [userId, APPLICATION_STATUS.CLOSED]
  );
}

async function latestAaSession(applicationId) {
  if (!applicationId) return null;
  return db.query(
    `SELECT id, hosted_url, status, raw_report_json
     FROM ${TABLES.AA_CONSENT_SESSIONS}
     WHERE loan_application_id = ?
     ORDER BY id DESC
     LIMIT 1`,
    [applicationId]
  );
}

async function assertClosedLoanEligible(userId) {
  const creditPolicyService = require('../credit-policy/creditPolicyService');
  const eligibility = await creditPolicyService.evaluateReloanEligibility(userId);
  if (!eligibility.allowed) {
    throw httpError(400, eligibility.userMessage || 'Not eligible for a reloan', eligibility.code);
  }
  const closed = await latestClosedLoan(userId);
  if (!closed) {
    throw httpError(400, 'A reloan is available after a loan is closed.', 'NO_CLOSED_LOAN');
  }
  return { eligibility, closed };
}

function present(app, session) {
  return {
    applicationId: app?.id || null,
    applicationStatus: app?.application_status || null,
    reloanAutoSubmit: app?.reloan_auto_submit || null,
    reloanInitiatedBy: app?.reloan_initiated_by || null,
    reloanError: app?.reloan_error || null,
    hostedUrl: session?.hosted_url || null,
    aaConsentStatus: session?.status || null,
  };
}

async function loadApp(applicationId) {
  return db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, application_status, purpose, reloan_auto_submit, reloan_initiated_by, reloan_error',
    'id = ?',
    [applicationId]
  );
}

async function markFailed(applicationId, message) {
  await db.update(
    TABLES.LOAN_APPLICATIONS,
    {
      reloan_auto_submit: 'failed',
      reloan_error: clip(message) || 'Reloan could not be submitted',
    },
    'id = ?',
    [applicationId]
  );
}

/**
 * Claim a pending reloan draft and submit it from the fresh AA report.
 * Safe to call from the webhook, status poll, and reconcile worker.
 */
async function tryAutoSubmitReloan(applicationId) {
  if (!applicationId) return { skipped: true, reason: 'missing_application' };

  const claimed = await db.update(
    TABLES.LOAN_APPLICATIONS,
    { reloan_auto_submit: 'submitting', reloan_error: null },
    'id = ? AND reloan_auto_submit = ? AND application_status = ?',
    [applicationId, 'pending', APPLICATION_STATUS.DRAFT]
  );
  if (!claimed.affected_rows) {
    const current = await loadApp(applicationId);
    return {
      skipped: true,
      reloanAutoSubmit: current?.reloan_auto_submit || null,
      applicationStatus: current?.application_status || null,
    };
  }

  const app = await loadApp(applicationId);
  if (!app) return { skipped: true, reason: 'missing_application' };

  try {
    const { persistOnboardingAaFromSession } = require('../../../credit-decision/services/creditDecisionService');
    const persisted = await persistOnboardingAaFromSession(app.id, app.user_id);
    if (!persisted?.persisted) {
      await db.update(
        TABLES.LOAN_APPLICATIONS,
        { reloan_auto_submit: 'pending' },
        'id = ? AND reloan_auto_submit = ?',
        [applicationId, 'submitting']
      );
      return { skipped: true, reason: persisted?.reason || 'aa_not_ready' };
    }

    const { carryForwardReloanData } = require('./reloanCarryForwardService');
    await carryForwardReloanData(app.user_id, app.id).catch(() => {});

    // Ensure all carried-forward repeat customer onboarding steps are completed on this draft
    for (const step of ['eligibility', 'selfie', 'ekyc', 'reference', 'disbursal_bank', 'bank_statement']) {
      await loanService.updateApplicationStep(
        app.user_id,
        step,
        STEP_STATUS.COMPLETED,
        app.id
      ).catch(() => {});
    }

    const { createDecision } = require('../../../underwriting/services/decisionService');
    const decisionResult = await createDecision({
      loanApplicationId: app.id,
      refresh: true,
      refreshReason: 'Reloan auto submit after fresh AA',
    });
    const decision = decisionResult?.decision;
    const closed = await latestClosedLoan(app.user_id);

    const creditPolicyService = require('../credit-policy/creditPolicyService');
    const cleanOnTimeRepeat = await creditPolicyService.hasOnTimeClosedLoan(app.user_id).catch(() => false);
    const normallyClosed = await creditPolicyService._hasNormallyClosedLoan(app.user_id).catch(() => false);

    const terms = termsFromDecision(
      decision,
      app.purpose || closed?.purpose || 'personal',
      {
        cleanOnTimeRepeat: cleanOnTimeRepeat || normallyClosed,
        isRepeat: Boolean(closed),
        previousLoan: closed,
      }
    );

    await loanService.submitLoanApplication(app.user_id, {
      applicationId: app.id,
      purpose: terms.purpose,
      principalAmount: terms.principalAmount,
      tenureDays: terms.tenureDays,
      selectedRepaymentDate: terms.selectedRepaymentDate,
    });

    const calc = productService.calculateLoanDetails(
      terms.principalAmount,
      terms.tenureDays,
      terms.roi,
      { process_fee: terms.feePct }
    );
    await db.update(
      TABLES.LOAN_APPLICATIONS,
      {
        applied_interest_rate_daily: terms.roi,
        interest_rate_per_day: terms.roi / 100,
        processing_fee_percent: terms.feePct,
        processing_fee_amount: calc.total_fees,
        interest_amount: calc.interest_amount,
        total_payable: calc.total_repayment,
        total_repayment_amount: calc.total_repayment,
        disbursement_amount: calc.disbursement_amount,
        total_deductions: calc.total_deductions,
        fee_breakdown: JSON.stringify(calc),
        due_date: terms.selectedRepaymentDate,
        reloan_auto_submit: 'submitted',
        reloan_error: null,
      },
      'id = ?',
      [app.id]
    );

    return {
      submitted: true,
      applicationId: app.id,
      principalAmount: terms.principalAmount,
      tenureDays: terms.tenureDays,
      outcome: decision?.outcome || null,
    };
  } catch (err) {
    await markFailed(applicationId, err.message);
    console.error(`[Reloan] auto-submit failed for application ${applicationId}:`, err.message);
    return { submitted: false, failed: true, error: err.message };
  }
}

async function startReloan(userId, { initiatedBy }) {
  if (!['customer', 'credit_manager'].includes(initiatedBy)) {
    throw httpError(400, 'Invalid reloan initiator', 'BAD_INITIATOR');
  }
  const { closed } = await assertClosedLoanEligible(userId);
  const active = await fetchActiveApplication(userId, { attachDueDate: false });
  if (active && active.application_status !== APPLICATION_STATUS.DRAFT) {
    throw httpError(400, 'You already have an active loan application', 'ACTIVE_LOAN');
  }

  if (active && ['pending', 'submitting', 'failed'].includes(active.reloan_auto_submit)) {
    const session = await latestAaSession(active.id);
    const status = String(session?.status || '').toLowerCase();
    if (session?.raw_report_json || ['granted', 'report_ready'].includes(status)) {
      if (active.reloan_auto_submit === 'failed') {
        await db.update(
          TABLES.LOAN_APPLICATIONS,
          { reloan_auto_submit: 'pending', reloan_error: null },
          'id = ?',
          [active.id]
        );
      }
      await tryAutoSubmitReloan(active.id);
      const refreshed = await loadApp(active.id);
      return present(refreshed, session);
    }
    if (session?.hosted_url && ['pending', 'in_progress'].includes(status)) {
      return present(active, session);
    }
  }

  const draft = await loanService.initializeLoanApplication(userId, {
    purpose: closed.purpose || 'personal',
    skipBankStatementCarryForward: true,
  });

  await db.update(
    TABLES.LOAN_APPLICATIONS,
    {
      reloan_auto_submit: 'pending',
      reloan_initiated_by: initiatedBy,
      reloan_error: null,
      purpose: closed.purpose || 'personal',
    },
    'id = ?',
    [draft.applicationId]
  );
  await loanService.updateApplicationStep(
    userId,
    'bank_statement',
    STEP_STATUS.PENDING,
    draft.applicationId
  );

  const { forceStartAaConsentForRef } = require('../../../credit-decision/services/creditDecisionService');
  let aa;
  try {
    aa = await forceStartAaConsentForRef(String(draft.applicationId), {
      forceNew: true,
      sendEmail: initiatedBy === 'credit_manager',
    });
  } catch (err) {
    await markFailed(draft.applicationId, err.message);
    throw httpError(err.statusCode || 502, err.message || 'Could not start Account Aggregator', err.code);
  }

  if (aa.alreadyGranted) {
    await tryAutoSubmitReloan(draft.applicationId);
  }

  const refreshed = await loadApp(draft.applicationId);
  return {
    ...present(refreshed, { hosted_url: aa.hostedUrl, status: aa.aaConsentStatus }),
    leadId: draft.leadId || null,
    alreadyGranted: Boolean(aa.alreadyGranted),
  };
}

async function getReloanStatus(userId) {
  const active = await fetchActiveApplication(userId, { attachDueDate: false });
  if (active && ['pending', 'submitting'].includes(active.reloan_auto_submit)) {
    try {
      const { getAaStatusForCustomer } = require('../../../credit-decision/services/creditDecisionService');
      await getAaStatusForCustomer(userId, active.id);
    } catch (err) {
      console.error('[Reloan] status sync failed:', err.message);
    }
  }
  const app = active ? await loadApp(active.id) : null;
  const session = app ? await latestAaSession(app.id) : null;
  let eligible = false;
  let blockReason = null;
  try {
    await assertClosedLoanEligible(userId);
    eligible = !app || app.application_status === APPLICATION_STATUS.DRAFT;
  } catch (err) {
    blockReason = err.message;
  }
  return {
    ...present(app, session),
    eligible,
    blockReason,
  };
}

module.exports = {
  startReloan,
  getReloanStatus,
  tryAutoSubmitReloan,
  termsFromDecision,
};
