const crypto = require('crypto');
const path = require('path');
const { TABLES } = require('./shared');
const productService = require('../../../loan/services/product/productService');
const redis = require('../../../../utils/infra/redis');
const { enrichSelfieRecord, enrichKycRecord, enrichMediaField, resolveDisplayUrl } = require('../../../../utils/loan/mediaDisplay');
const { normalizeEmail, assertPersonalEmailAvailableForUser } = require('../../../../utils/identity/emailOwnership');
const { resolveApplicationRef } = require('../../../../utils/loan/resolveApplicationRef');
const { clearCache } = require('../../../../middleware/cacheMiddleware');
const { assignLeadIds, assignLoanAccountNumber, shouldIssueLoanAccount, publicLoanRef } = require('../../../../utils/identity/customerIdentity');
const { autoAssignCreditManagers, assignCreditManager, assignCreditManagerOnSubmit } = require('../allocation/creditAllocationService');
const { canFillApplication } = require('../../../../utils/identity/staffPii');
const s3Service = require('../../../../services/infra/s3Service');
const { validateUploadFile, resolveAudioMime } = require('../../../../config/uploadValidation');

/**
 * True when the customer had an earlier disbursed/closed loan before this one.
 *
 * Previously a derived table (SELECT user_id, MIN(created_at) ... GROUP BY user_id),
 * which MySQL materialised over the whole loan table on every list request, ignoring
 * the page's LIMIT — ~206 ms at 200k rows. As a select-list EXISTS it is evaluated
 * only for the rows actually returned and rides idx_la_user_status_created (~2 ms).
 * Keep that index in place.
 */
const repeatCustomerExists = (qbName = '') => `EXISTS (
  SELECT ${qbName ? `/*+ QB_NAME(${qbName}) */ ` : ''}1 FROM ${TABLES.LOAN_APPLICATIONS} prior
  WHERE prior.user_id = la.user_id
    AND prior.application_status IN ('disbursed', 'closed')
    AND prior.created_at < la.created_at
)`;

/** Select-list flag — never a semi-join candidate, evaluated per returned row only. */
const REPEAT_CUSTOMER_EXISTS = repeatCustomerExists();

/** WHERE-clause form, named so the data query can opt out of the semi-join rewrite. */
const REPEAT_CUSTOMER_FILTER_EXISTS = repeatCustomerExists('repeat_sq');

/**
 * As a WHERE predicate the optimizer rewrites this EXISTS into a semi-join, then picks
 * tbl_users as the driving table and full-scans it into a temporary + filesort: ~4.4 s
 * for one page at 200k rows. Blocking the rewrite keeps la driving via idx_created_at,
 * so the backward scan stops at LIMIT (~2 ms).
 *
 * Data query only. The COUNT has no LIMIT to stop at and genuinely wants the semi-join
 * (~0.5 s vs ~1.7 s hinted), so queryLib's count path deliberately omits this.
 */
const REPEAT_FILTER_HINT = '/*+ NO_SEMIJOIN(@repeat_sq) */';

const ADMIN_DOC_COLUMNS = {
  residence: 'id, loan_application_id, document_type, document_url, file_format, verification_status, ocr_status, rejection_reason, created_at',
  references: 'id, user_id, reference_type, reference_name, reference_mobile, reference_email, relationship, verification_status, verification_call_id, verified_at, created_at, auto_verified, source_reference_id, verification_source_application_id, mobile_linked_name, name_match, name_match_score, name_lookup_message, name_lookup_at',
  steps: 'id, step_name, step_order, step_status, completed_at, loan_application_id',
  bankStatements: 'id, loan_application_id, statement_url, file_format, analysis_status, bank_name, account_number_masked, fetch_type, created_at',
  salarySlips: 'id, loan_application_id, file_url, file_format, month_tag, verification_status, uploaded_at, created_at',
  esign: 'id, loan_application_id, document_type, signed_document_url, esign_status, status, signed_at, created_at',
  breSummary: 'id, overall_decision, approval_score, risk_score, evaluated_at, requires_manual_review, manual_decision, created_at',
};

const ADMIN_LOAN_APP_COLUMNS = [
  'la.id', 'la.user_id', 'la.product_id',
  'la.application_status', 'la.customer_status', 'la.internal_status',
  'la.mandate_status',
  'la.purpose', 'la.purpose_description', 'la.principal_amount', 'la.approved_amount',
  'la.tenure_days', 'la.applied_interest_rate_daily', 'la.interest_rate_per_day',
  'la.processing_fee_percent', 'la.approved_interest_rate', 'la.approved_tenure_months',
  'la.total_repayment_amount', 'la.total_deductions', 'la.disbursement_amount',
  'la.total_payable', 'la.interest_amount', 'la.processing_fee_amount',
  'la.due_date',
  'la.submitted_at', 'la.approved_at', 'la.disbursed_at', 'la.offer_sent_at',
  'la.offer_accepted_at', 'la.esign_completed_at', 'la.closed_at', 'la.created_at', 'la.updated_at',
  'la.rejection_reason', 'la.admin_remarks',
  'la.bre_decision', 'la.bre_approval_score', 'la.bre_risk_score', 'la.is_fraud_flag',
  'la.locked_by', 'la.locked_at', 'la.assigned_to', 'la.assigned_at',
  'la.credit_assigned_to', 'la.credit_assigned_at',
  'la.lead_id', 'la.lead_seq', 'la.loan_account_number',
  'la.video_declaration_url', 'la.device_id', 'la.ip_address', 'la.assisted_token',
  'la.last_call_at', 'la.last_call_status'
].join(', ');

module.exports = {
  crypto,
  path,
  productService,
  redis,
  enrichSelfieRecord,
  enrichKycRecord,
  enrichMediaField,
  normalizeEmail,
  assertPersonalEmailAvailableForUser,
  resolveApplicationRef,
  clearCache,
  assignLeadIds,
  assignLoanAccountNumber,
  shouldIssueLoanAccount,
  publicLoanRef,
  autoAssignCreditManagers,
  assignCreditManager,
  assignCreditManagerOnSubmit,
  canFillApplication,
  s3Service,
  validateUploadFile,
  resolveAudioMime,
  resolveDisplayUrl,
  repeatCustomerExists,
  REPEAT_CUSTOMER_EXISTS,
  REPEAT_CUSTOMER_FILTER_EXISTS,
  REPEAT_FILTER_HINT,
  ADMIN_DOC_COLUMNS,
  ADMIN_LOAN_APP_COLUMNS,
};
