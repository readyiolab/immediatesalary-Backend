const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { getDefaultFees } = require('../../../../config/loanTermsDefaults');
const { resolveCamPolicy } = require('../../config/camPolicyDefaults');
const { calculateCam } = require('./camCalculationEngine');
const { normalizeParticulars } = require('./camFieldCatalog');

/**
 * Run CAM engine for an application. Terms come from CAM particulars + CAM policy defaults.
 */
async function calculateForApplication(applicationId, particularsInput = {}, options = {}) {
  const app = await db.query(
    `SELECT la.id, la.principal_amount, la.requested_amount, la.approved_amount,
            la.tenure_days, la.user_id, la.fee_breakdown, up.max_loan_amount
     FROM ${TABLES.LOAN_APPLICATIONS} la
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
     WHERE la.id = ?`,
    [applicationId]
  );
  if (!app) {
    const err = new Error('Application not found');
    err.statusCode = 404;
    throw err;
  }

  let fees = getDefaultFees();
  if (app.fee_breakdown) {
    try {
      const parsed = typeof app.fee_breakdown === 'string' ? JSON.parse(app.fee_breakdown) : app.fee_breakdown;
      if (parsed && typeof parsed === 'object') {
        fees = { ...fees, ...parsed };
      }
    } catch (_) {}
  }

  const particulars = normalizeParticulars(particularsInput);
  if (!particulars.loan_applied && (app.principal_amount || app.requested_amount || app.approved_amount)) {
    particulars.loan_applied = String(
      app.requested_amount || app.principal_amount || app.approved_amount
    );
  }
  if (!particulars.tenure_days && app.tenure_days) {
    particulars.tenure_days = String(app.tenure_days);
  }

  const policy = resolveCamPolicy({
    fees,
    customerMax: app.max_loan_amount,
    particulars,
  });

  if (!particulars.roi_pct) {
    particulars.roi_pct = String(policy.roi_pct);
  }
  if (!particulars.eligible_foir_pct) {
    particulars.eligible_foir_pct = String(policy.eligible_foir_pct);
  }
  if (!particulars.gst_pct) {
    particulars.gst_pct = String(policy.gst_pct);
  }
  if (!particulars.admin_fee_pct) {
    particulars.admin_fee_pct = String(policy.admin_fee_pct);
  }
  if (!particulars.penal_roi) {
    particulars.penal_roi = String(policy.penal_roi_pct);
  }

  const result = calculateCam(particulars, policy, {
    honorRecommendedOverride: options.honorRecommendedOverride !== false,
  });

  return {
    ...result,
    policy: {
      config_version: policy.config_version,
      product_max: policy.product_max,
      amount_max: policy.amount_max,
      customer_max: policy.customer_max,
      risk_max: policy.risk_max,
      eligible_foir_pct: policy.eligible_foir_pct,
      admin_fee_pct: policy.admin_fee_pct,
      gst_pct: policy.gst_pct,
      roi_pct: policy.roi_pct,
      roi_frequency: policy.roi_frequency,
      appraisal_method: policy.appraisal_method,
      scheme_name: policy.scheme_name,
      product_name: policy.scheme_name,
    },
  };
}

module.exports = {
  calculateForApplication,
};
