/**
 * Lazy section loaders for admin application detail.
 * Bootstrap (GET /applications/:id) stays lean; tabs fetch these on demand.
 */
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { enrichSelfieRecord, enrichKycRecord, resolveDisplayUrl, attachInlineView } = require('../../../../utils/loan/mediaDisplay');
const { maskAccountNumber, maskPAN } = require('../../../../utils/common/helpers');
const productService = require('../../../loan/services/product/productService');
const { resolveApplicationRef } = require('../../../../utils/loan/resolveApplicationRef');
const { presentApplicantJourney } = require('./applicantJourneyPresenter');

const DOC_COLUMNS = {
  residence:
    'id, loan_application_id, document_type, document_url, file_format, verification_status, ocr_status, rejection_reason, created_at, source_application_id, carried_forward_at',
  steps: 'id, step_name, step_order, step_status, completed_at, loan_application_id',
  bankStatements:
    'id, loan_application_id, statement_url, file_format, analysis_status, bank_name, account_number_masked, fetch_type, created_at, CASE WHEN statement_password IS NOT NULL AND statement_password != \'\' THEN 1 ELSE 0 END AS has_password',
  salarySlips:
    'id, loan_application_id, file_url, file_format, month_tag, verification_status, uploaded_at, created_at, source_application_id, carried_forward_at',
  esign:
    'id, loan_application_id, document_type, signed_document_url, esign_status, status, signed_at, created_at',
  references:
    'id, user_id, reference_type, reference_name, reference_mobile, reference_email, relationship, verification_status, verification_call_id, verified_at, created_at, auto_verified, source_reference_id, verification_source_application_id, mobile_linked_name, name_match, name_match_score, name_lookup_message, name_lookup_at',
  otherDocs:
    'id, user_id, loan_application_id, document_label, document_url, file_format, uploaded_by, created_at, source_application_id, carried_forward_at',
  remarks:
    'id, loan_application_id, document_category, document_id, remark, admin_id, created_at, updated_at',
};

async function resolveId(applicationRef) {
  const raw = String(applicationRef || '').trim();
  if (/^\d+$/.test(raw)) return Number(raw);
  return resolveApplicationRef(raw);
}

function parseJsonMaybe(value) {
  if (value == null) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * Map latest tbl_uan_verifications row → employment payload for Digitap KYC Step 7.
 */
function buildEmploymentFromUanRow(uanRow) {
  if (!uanRow) return null;

  let history = parseJsonMaybe(uanRow.employment_history);
  if (!Array.isArray(history)) history = [];

  const mapped = parseJsonMaybe(uanRow.verification_response) || {};
  const summary = mapped.summary && typeof mapped.summary === 'object' ? mapped.summary : null;
  const uanList = Array.isArray(mapped.uan_list)
    ? mapped.uan_list
    : uanRow.uan
      ? [uanRow.uan]
      : [];
  const basicByUan =
    mapped.basic_details_by_uan && typeof mapped.basic_details_by_uan === 'object'
      ? mapped.basic_details_by_uan
      : {};

  return {
    uan: uanRow.uan || mapped.uan || null,
    uan_status: uanRow.uan_status || uanRow.status || null,
    moonlighting_detected:
      uanRow.moonlighting_detected ??
      (mapped.moonlighting_detected ? 1 : 0),
    employment_history: history.length
      ? history
      : Array.isArray(mapped.employment_history)
        ? mapped.employment_history
        : [],
    summary,
    uan_list: uanList,
    basic_details_by_uan: basicByUan,
    epfo_details: mapped.epfo_details || null,
    name_dob_filtering_score: mapped.name_dob_filtering_score ?? null,
    input_data: mapped.input_data || null,
    verified_at: uanRow.uan_verified_at || uanRow.created_at || null,
    mobile_number: uanRow.mobile_number || null,
    carried_from_application_id: uanRow.source_application_id || null,
    carried_from_lead_id: uanRow.source_lead_id || null,
  };
}

async function loadEmploymentForApplication(applicationId) {
  const uanRow = await db.query(
    `SELECT uv.status AS uan_status, uv.status, uv.uan, uv.moonlighting_detected,
            uv.employment_history, uv.verification_response, uv.mobile_number,
            uv.created_at AS uan_verified_at, uv.created_at,
            uv.source_application_id, src.lead_id AS source_lead_id
     FROM tbl_uan_verifications uv
     LEFT JOIN ${TABLES.LOAN_APPLICATIONS} src ON src.id = uv.source_application_id
     WHERE uv.application_id = ?
     ORDER BY uv.id DESC
     LIMIT 1`,
    [applicationId]
  ).catch(() => null);
  return buildEmploymentFromUanRow(uanRow);
}

/** Easebuzz sometimes stored error sentences in access_key before the guard existed. */
function extractMandateLastError(accessKey, providerResponse) {
  const key = String(accessKey || '').trim();
  if (key && !/^[a-zA-Z0-9]+$/.test(key) && !key.startsWith('mock-')) {
    return key;
  }
  const raw = parseJsonMaybe(providerResponse) || providerResponse;
  if (!raw || typeof raw !== 'object') return null;
  const candidates = [raw.error_desc, raw.msg, raw.message, raw.data, raw.error_message];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() && !/^[a-zA-Z0-9]+$/.test(c.trim())) {
      return c.trim();
    }
  }
  return null;
}

/**
 * Stale when missing, zeroed against a positive principal, or principal/tenure mismatch.
 */
function isFeeBreakdownStale(feeBreakdown, principal, tenureDays) {
  const fee = parseJsonMaybe(feeBreakdown);
  if (!fee || typeof fee !== 'object') return true;

  const calc = fee._calculated && typeof fee._calculated === 'object' ? fee._calculated : fee;
  const storedPrincipal = Number(calc.principal_amount);
  const storedTenure = Number(calc.tenure_days);
  const p = Number(principal) || 0;
  const t = Number(tenureDays) || 0;

  if (p > 0 && (!Number.isFinite(storedPrincipal) || storedPrincipal <= 0)) return true;
  if (p > 0 && Number.isFinite(storedPrincipal) && Math.abs(storedPrincipal - p) > 0.5) return true;
  if (t > 0 && Number.isFinite(storedTenure) && storedTenure > 0 && storedTenure !== t) return true;

  const fees = Array.isArray(calc.fee_breakdown) ? calc.fee_breakdown : null;
  if (p > 0 && fees && fees.length > 0 && fees.every((f) => !Number(f.fee_amount))) return true;

  const totalFees = Number(calc.total_fees);
  const interest = Number(calc.interest_amount);
  if (p > 0 && totalFees === 0 && interest === 0 && (Number(calc.total_repayment) || 0) === 0) {
    return true;
  }

  return false;
}

/** Percent map already saved on the offer. Ignores the product default (usually 10%). */
function savedFeePercents(app) {
  const stored = parseJsonMaybe(app.fee_breakdown) || {};
  const map = {};
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [code, raw] of Object.entries(stored)) {
      if (String(code).startsWith('_')) continue;
      const value = typeof raw === 'object' && raw !== null
        ? parseFloat(raw.value ?? raw.default_value ?? raw.fee_percent)
        : parseFloat(raw);
      if (Number.isFinite(value)) map[code] = value;
    }
  }
  if (map.process_fee == null && map.processing_fee == null) {
    const pct = Number(app.processing_fee_percent);
    if (Number.isFinite(pct)) map.process_fee = pct;
  }
  return Object.keys(map).length ? map : null;
}

async function recomputeFeeBreakdown(app) {
  const principal =
    Number(app.approved_amount) || Number(app.principal_amount) || 0;
  const tenureDays = Number(app.tenure_days) || 0;
  if (!principal || !tenureDays) return null;

  const productId = app.product_id || 1;
  const product = await productService.getProductById(productId);
  const dailyRate =
    Number(app.applied_interest_rate_daily) ||
    Number(product?.default_interest_rate_daily) ||
    1;
  const savedFees = savedFeePercents(app);
  const feeStructure = savedFees || await productService.getDefaultFees(product?.id || productId);
  const loanCalc = productService.calculateLoanDetails(
    principal,
    tenureDays,
    dailyRate,
    feeStructure
  );

  const getFeeAmount = (code) => {
    const fee = (loanCalc.fee_breakdown || []).find((f) => f.fee_code === code);
    return fee ? fee.fee_amount : 0;
  };

  return {
    processingFee: getFeeAmount('process_fee') || getFeeAmount('processing_fee'),
    kycVerificationFee: getFeeAmount('verification_charges') || getFeeAmount('kyc_fee'),
    onBoardingFee: getFeeAmount('onboarding_fee') || getFeeAmount('convenience_charges'),
    totalFees: loanCalc.total_fees,
    gst: loanCalc.gst_on_fees,
    totalDeductible: loanCalc.total_deductions,
    netDisbursedAmount: loanCalc.disbursement_amount,
    dailyInterestRate: Number(dailyRate).toFixed(3),
    tenorDays: tenureDays,
    totalInterest: loanCalc.interest_amount,
    totalRepayable: loanCalc.total_repayment,
    _calculated: loanCalc,
    _recomputed: true,
  };
}

/** Adds carried_from_lead_id to reloan copies (rows with source_application_id). */
async function attachCarriedFromLeadIds(rowGroups) {
  const sourceIds = [
    ...new Set(
      rowGroups
        .flat()
        .map((row) => Number(row.source_application_id))
        .filter((id) => Number.isFinite(id) && id > 0)
    ),
  ];
  const leadIdByAppId = {};
  if (sourceIds.length) {
    const apps = await db.queryAll(
      `SELECT id, lead_id FROM ${TABLES.LOAN_APPLICATIONS} WHERE id IN (${sourceIds.map(() => '?').join(',')})`,
      sourceIds
    );
    (apps || []).forEach((app) => {
      leadIdByAppId[Number(app.id)] = app.lead_id;
    });
  }
  return rowGroups.map((rows) =>
    rows.map((row) => ({
      ...row,
      carried_from_lead_id: row.source_application_id
        ? leadIdByAppId[Number(row.source_application_id)] || `#${row.source_application_id}`
        : null,
    }))
  );
}

async function getDocumentsSection(applicationRef, options = {}) {
  const applicationId = await resolveId(applicationRef);
  if (!applicationId) throw new Error('Application not found');

  const includePassword = options.includeStatementPassword === true;

  const [residenceProofs, bankStatements, salarySlips, esignDocs, otherDocuments, documentRemarks] =
    await Promise.all([
      db.selectAll(
        TABLES.RESIDENCE_PROOFS,
        DOC_COLUMNS.residence,
        'loan_application_id = ?',
        [applicationId],
        'ORDER BY created_at DESC'
      ),
      db.queryAll(
        includePassword
          ? `SELECT id, loan_application_id, statement_url, file_format, analysis_status, bank_name,
                account_number_masked, fetch_type, created_at, statement_password,
                source_application_id, carried_forward_at,
                CASE WHEN statement_password IS NOT NULL AND statement_password != '' THEN 1 ELSE 0 END AS has_password
         FROM ${TABLES.BANK_STATEMENTS}
         WHERE loan_application_id = ?
         ORDER BY created_at DESC`
          : `SELECT id, loan_application_id, statement_url, file_format, analysis_status, bank_name,
                account_number_masked, fetch_type, created_at, source_application_id, carried_forward_at,
                CASE WHEN statement_password IS NOT NULL AND statement_password != '' THEN 1 ELSE 0 END AS has_password
         FROM ${TABLES.BANK_STATEMENTS}
         WHERE loan_application_id = ?
         ORDER BY created_at DESC`,
        [applicationId]
      ),
      db.selectAll(
        'tbl_salary_slips',
        DOC_COLUMNS.salarySlips,
        'loan_application_id = ?',
        [applicationId],
        'ORDER BY created_at DESC'
      ),
      db.queryAll(
        `SELECT e.id, e.loan_application_id, e.document_type, e.signed_document_url, e.esign_status, e.status,
                e.signed_at, e.created_at, e.initiated_by_admin_id, e.esign_provider, a.full_name AS initiated_by_name
         FROM tbl_esign_documents e
         LEFT JOIN ${TABLES.ADMINS} a ON a.id = e.initiated_by_admin_id
         WHERE e.loan_application_id = ?
         ORDER BY e.created_at DESC`,
        [applicationId]
      ).catch(() =>
        db.selectAll(
          'tbl_esign_documents',
          DOC_COLUMNS.esign,
          'loan_application_id = ?',
          [applicationId],
          'ORDER BY created_at DESC'
        )
      ),
      db
        .selectAll(
          TABLES.APPLICATION_OTHER_DOCUMENTS,
          DOC_COLUMNS.otherDocs,
          'loan_application_id = ?',
          [applicationId],
          'ORDER BY created_at DESC'
        )
        .catch(() => []),
      db
        .selectAll(
          TABLES.DOCUMENT_REMARKS,
          DOC_COLUMNS.remarks,
          'loan_application_id = ?',
          [applicationId],
          'ORDER BY id DESC'
        )
        .catch(() => []),
    ]);

  const bankRows = Array.isArray(bankStatements) ? bankStatements : [];
  const withCarriedFrom = await attachCarriedFromLeadIds([
    residenceProofs || [],
    bankRows,
    salarySlips || [],
    otherDocuments || [],
  ]);

  return {
    residenceProofs: withCarriedFrom[0].map((row) => attachInlineView(row, 'document_url', 'residence-proofs')),
    bankStatements: withCarriedFrom[1].map((row) => attachInlineView({
      ...row,
      has_password: Boolean(Number(row.has_password) || (row.statement_password && String(row.statement_password).length > 0)),
      statement_password: includePassword ? (row.statement_password || null) : undefined,
    }, 'statement_url', 'bank-statements')),
    salarySlips: withCarriedFrom[2].map((row) => attachInlineView(row, 'file_url', 'salary-slips')),
    esignDocs: (esignDocs || []).map((doc) => {
      const signedUrl = doc.signed_document_url;
      const displayUrl = signedUrl
        ? resolveDisplayUrl(signedUrl, { category: 'esign-documents', inline: true, contentType: 'application/pdf' })
        : null;
      return {
        ...doc,
        signed_document_url: displayUrl || signedUrl,
        document_url: displayUrl || signedUrl,
        raw_signed_document_url: signedUrl,
        view_url: displayUrl || signedUrl,
        display_url: displayUrl || signedUrl,
      };
    }),
    otherDocuments: withCarriedFrom[3].map((row) => attachInlineView(row, 'document_url', 'documents')),
    documentRemarks: documentRemarks || [],
  };
}

async function getKycSection(applicationRef) {
  const applicationId = await resolveId(applicationRef);
  if (!applicationId) throw new Error('Application not found');

  const loadKycRow = () => db.query(
    `
    SELECT la.id, la.user_id,
           up.pancard as profile_pancard, up.pancard_verified as profile_pancard_verified,
           ekyc.kyc_type, ekyc.verification_status as kyc_status, ekyc.aadhaar_name, ekyc.aadhaar_number_masked,
           ekyc.aadhaar_photo_url, ekyc.aadhaar_dob, ekyc.aadhaar_gender, ekyc.aadhaar_address,
           ekyc.verification_response, ekyc.verified_at as kyc_verified_at, ekyc.digio_request_id, ekyc.digilocker_code,
           su.id as selfie_id, su.verification_status as selfie_status, su.selfie_url,
           su.face_match_score, su.face_match_status, su.liveness_check,
           su.latitude as selfie_latitude, su.longitude as selfie_longitude,
           su.wf_status as selfie_wf_status, su.wf_reason_code as selfie_wf_reason_code,
           su.wf_customer_message as selfie_wf_customer_message,
           pv.pan_number as pan_verified_number, pv.full_name as pan_verified_name,
           pv.status as pan_verification_status, pv.created_at as pan_verified_at,
           pv.wf_source as pan_wf_source
    FROM ${TABLES.LOAN_APPLICATIONS} la
    LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
    LEFT JOIN ${TABLES.EKYC_VERIFICATIONS} ekyc ON ekyc.id = (
      SELECT MAX(e2.id) FROM ${TABLES.EKYC_VERIFICATIONS} e2 WHERE e2.user_id = la.user_id
    )
    LEFT JOIN ${TABLES.SELFIE_UPLOADS} su ON su.id = (
      SELECT MAX(s2.id) FROM ${TABLES.SELFIE_UPLOADS} s2 WHERE s2.user_id = la.user_id
    )
    LEFT JOIN ${TABLES.PAN_VERIFICATIONS} pv ON pv.id = (
      SELECT MAX(p2.id) FROM ${TABLES.PAN_VERIFICATIONS} p2 WHERE p2.user_id = la.user_id
    )
    WHERE la.id = ?
    `,
    [applicationId]
  );

  let row = await loadKycRow();
  if (row?.user_id && row.kyc_status !== 'verified') {
    try {
      const kycService = require('../../../kyc/services/kycService');
      await kycService.syncDigitapDigilockerIfReady(row.user_id);
      row = await loadKycRow();
    } catch (err) {
      console.error('[getKycSection] DigiLocker sync skipped:', err.message);
    }
  }

  if (!row) throw new Error('Application not found');

  // Profile flag can go stale while the latest PAN record is still valid for the same PAN
  let profilePanVerified = row.profile_pancard_verified;
  if (
    Number(profilePanVerified) !== 1 &&
    String(row.pan_verification_status || '').toLowerCase() === 'valid' &&
    row.pan_verified_number &&
    row.profile_pancard &&
    String(row.pan_verified_number).toUpperCase() === String(row.profile_pancard).toUpperCase()
  ) {
    try {
      await db.update(TABLES.USER_PROFILES, { pancard_verified: 1 }, 'user_id = ?', [row.user_id]);
      profilePanVerified = 1;
    } catch (err) {
      console.error('[getKycSection] PAN flag repair failed:', err.message);
    }
  }

  const kyc = enrichKycRecord({
    kyc_type: row.kyc_type,
    verification_status: row.kyc_status,
    aadhaar_name: row.aadhaar_name,
    aadhaar_number_masked: row.aadhaar_number_masked,
    aadhaar_photo_url: row.aadhaar_photo_url,
    aadhaar_dob: row.aadhaar_dob,
    aadhaar_gender: row.aadhaar_gender,
    aadhaar_address: row.aadhaar_address,
    verification_response: row.verification_response,
    verified_at: row.kyc_verified_at,
    digio_request_id: row.digio_request_id,
    digilocker_code: row.digilocker_code,
  });

  const selfie = enrichSelfieRecord(
    row.selfie_id
      ? {
          id: row.selfie_id,
          status: row.selfie_status,
          verification_status: row.selfie_status,
          selfie_url: row.selfie_url,
          face_match_score: row.face_match_score,
          face_match_status: row.face_match_status,
          liveness_check: row.liveness_check,
          latitude: row.selfie_latitude,
          longitude: row.selfie_longitude,
          wf_status: row.selfie_wf_status,
          wf_reason_code: row.selfie_wf_reason_code,
          wf_customer_message: row.selfie_wf_customer_message,
        }
      : null
  );

  const panVerification = row.pan_verified_number
    ? {
        pancard: row.pan_verified_number,
        full_name: row.pan_verified_name,
        verification_status: row.pan_verification_status,
        verified_at: row.pan_verified_at,
        wf_source: row.pan_wf_source || null,
      }
    : null;

  const esignRows = await db.queryAll(
    `SELECT e.id, e.loan_application_id, e.document_type, e.signed_document_url, e.esign_status, e.status,
            e.signed_at, e.created_at, e.initiated_by_admin_id, e.esign_provider, e.esign_request_id,
            e.esign_response, a.full_name AS initiated_by_name
     FROM tbl_esign_documents e
     LEFT JOIN ${TABLES.ADMINS} a ON a.id = e.initiated_by_admin_id
     WHERE e.loan_application_id = ?
     ORDER BY e.id DESC
     LIMIT 8`,
    [applicationId]
  ).catch(() => []);

  const digitapEsignService = require('../../../../services/kyc/digitapEsignService');
  const esignDocs = (esignRows || []).map((doc) => {
    const signedUrl = doc.signed_document_url;
    const displayUrl = signedUrl
      ? resolveDisplayUrl(signedUrl, { category: 'esign-documents', inline: true, contentType: 'application/pdf' })
      : null;
    const digioSession = digitapEsignService.readStoredDigioEsignSession(doc.esign_response);
    const storedSigningLink =
      digioSession.signingLink ||
      digitapEsignService.readStoredSigningLink(doc.esign_response);
    const provider = String(doc.esign_provider || '').toLowerCase();
    const signingLink =
      provider === 'digio'
        ? storedSigningLink || null
        : digitapEsignService.resolveSigningUrl({
            eSignUrl: storedSigningLink,
            docId: doc.esign_request_id,
          });
    const { esign_response: _esignResponse, ...docRest } = doc;
    return {
      ...docRest,
      signed_document_url: displayUrl || signedUrl,
      document_url: displayUrl || signedUrl,
      raw_signed_document_url: signedUrl,
      view_url: displayUrl || signedUrl,
      display_url: displayUrl || signedUrl,
      signing_link: signingLink,
      token_id: provider === 'digio' ? digioSession.tokenId || null : null,
      identifier: provider === 'digio' ? digioSession.identifier || null : null,
    };
  });

  const employment = await loadEmploymentForApplication(applicationId);

  return {
    kyc_details: kyc
      ? {
          ...kyc,
          digio_status: kyc.verification_status,
          digio_request_id: kyc.digio_request_id || kyc.digilocker_code,
        }
      : null,
    selfie,
    pan_verification: panVerification,
    profile_pan: {
      pancard: row.profile_pancard || null,
      pancard_masked: row.profile_pancard ? maskPAN(row.profile_pancard) : null,
      pancard_verified: profilePanVerified,
    },
    esignDocs,
    employment,
  };
}

async function getBankSection(applicationRef) {
  const applicationId = await resolveId(applicationRef);
  if (!applicationId) throw new Error('Application not found');

  const row = await db.query(
    `
    SELECT la.id, la.user_id, la.product_id, la.principal_amount, la.approved_amount,
           la.tenure_days, la.applied_interest_rate_daily, la.fee_breakdown,
           la.processing_fee_percent, la.interest_amount, la.total_repayment_amount,
           la.total_deductions, la.disbursement_amount,
           dbd.bank_name, dbd.branch_name, dbd.account_holder_name,
           dbd.account_number, dbd.account_number_masked, dbd.ifsc_code, dbd.account_type,
           dbd.upi_id, dbd.is_verified, dbd.is_manual_verified,
           dbd.penny_drop_status, dbd.penny_drop_ref, dbd.penny_drop_remark, dbd.wf_customer_message,
           mr.status as mandate_status, mr.mandate_request_id as mandate_id,
           mr.access_key as mandate_access_key, mr.customer_authentication_id as mandate_customer_auth_id,
           mr.nach_txn_id as mandate_nach_txn_id, mr.authorization_url as mandate_authorization_url,
           mr.provider_response as mandate_provider_response
    FROM ${TABLES.LOAN_APPLICATIONS} la
    LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} dbd ON la.user_id = dbd.user_id AND dbd.is_primary = 1
    LEFT JOIN ${TABLES.MANDATE_REGISTRATIONS} mr ON mr.id = (
      SELECT m2.id FROM ${TABLES.MANDATE_REGISTRATIONS} m2
      WHERE m2.loan_application_id = la.id ORDER BY m2.id DESC LIMIT 1
    )
    WHERE la.id = ?
    `,
    [applicationId]
  );

  if (!row) throw new Error('Application not found');

  const bankDetails = (row.bank_name || row.ifsc_code || row.account_number || row.account_number_masked)
    ? {
        bank_name: row.bank_name,
        branch_name: row.branch_name,
        account_holder_name: row.account_holder_name,
        account_number: row.account_number,
        account_number_masked:
          row.account_number_masked || maskAccountNumber(row.account_number),
        ifsc_code: row.ifsc_code,
        account_type: row.account_type,
        upi_id: row.upi_id,
        is_verified: row.is_verified,
        is_manual_verified: row.is_manual_verified,
        penny_drop_status: row.penny_drop_status,
        penny_drop_remark: row.penny_drop_remark,
        penny_drop_ref: row.penny_drop_ref,
        wf_customer_message: row.wf_customer_message,
      }
    : null;

  let feeBreakdown = parseJsonMaybe(row.fee_breakdown);
  const principal = Number(row.approved_amount) || Number(row.principal_amount) || 0;
  const tenureDays = Number(row.tenure_days) || 0;

  if (isFeeBreakdownStale(feeBreakdown, principal, tenureDays)) {
    try {
      const fresh = await recomputeFeeBreakdown(row);
      if (fresh) feeBreakdown = fresh;
    } catch (err) {
      console.warn(`[getBankSection] fee recompute failed for ${applicationId}:`, err.message);
    }
  }

  const mandateAuthUrl = row.mandate_access_key
    ? (row.mandate_authorization_url || null)
    : null;
  const mandateLastError = extractMandateLastError(
    row.mandate_access_key,
    row.mandate_provider_response
  );

  return {
    bankDetails,
    fee_breakdown: feeBreakdown,
    mandateRegistration: row.mandate_id
      ? {
          status: row.mandate_status,
          mandate_id: row.mandate_id,
          txnid: row.mandate_id,
          customer_authentication_id: row.mandate_customer_auth_id || null,
          nach_txn_id: row.mandate_nach_txn_id || null,
          access_key: row.mandate_access_key || null,
          authorization_url: mandateAuthUrl,
          authLink: mandateAuthUrl,
          last_error: mandateLastError,
          needs_reregister: Boolean(mandateLastError && !mandateAuthUrl),
        }
      : null,
  };
}

async function getJourneySection(applicationRef) {
  const applicationId = await resolveId(applicationRef);
  if (!applicationId) throw new Error('Application not found');

  // Canonical catalog (same as customer progress) — sparse DB rows alone hide incomplete steps
  const APPLICATION_STEPS = [
    { name: 'eligibility', label: 'Check Eligibility', order: 1 },
    { name: 'selfie', label: 'Selfie Upload', order: 2 },
    { name: 'ekyc', label: 'eKYC Verification', order: 3 },
    { name: 'reference', label: 'Reference Details', order: 4 },
    { name: 'disbursal_bank', label: 'Bank Account Details', order: 5 },
    { name: 'bank_statement', label: 'Bank Statement Upload', order: 6 },
    { name: 'review', label: 'Review Application', order: 7 },
    { name: 'esign', label: 'E-Sign Agreement', order: 8 },
  ];

  const stageEventService = require('../../../loan/services/journey/stageEventService');
  const [dbSteps, appRow, pipeline] = await Promise.all([
    db.selectAll(
      TABLES.APPLICATION_STEPS,
      DOC_COLUMNS.steps,
      'loan_application_id = ?',
      [applicationId],
      'ORDER BY step_order ASC'
    ),
    db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, application_status, esign_completed_at',
      'id = ?',
      [applicationId]
    ),
    stageEventService.getJourneyPipeline(applicationId).catch((err) => {
      console.warn('[getJourneySection] pipeline skipped:', err.message);
      return null;
    }),
  ]);

  const byName = {};
  (dbSteps || []).forEach((s) => {
    if (!byName[s.step_name]) byName[s.step_name] = s;
  });

  const presented = presentApplicantJourney({
    catalog: APPLICATION_STEPS,
    byName,
    appStatus: appRow?.application_status,
    esignCompletedAt: appRow?.esign_completed_at,
    applicationId,
  });

  return {
    steps: presented.steps,
    summary: presented.summary,
    pipeline,
  };
}

const LOAN_HISTORY_ACTIVE_STATUSES = new Set(['disbursed', 'defaulted']);
const LOAN_HISTORY_CLOSED_STATUSES = new Set(['closed', 'settled']);

async function getLoanHistorySection(applicationRef) {
  const applicationId = await resolveId(applicationRef);
  if (!applicationId) throw new Error('Application not found');

  const appRow = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id', 'id = ?', [applicationId]);
  if (!appRow?.user_id) throw new Error('Application not found');

  const loans = await db.queryAll(
    `SELECT
       la.id, la.lead_id, la.loan_account_number, la.principal_amount, la.approved_amount,
       la.tenure_days, la.application_status, la.created_at, la.disbursed_at, la.closed_at,
       COALESCE(la.due_date, MAX(r.due_date)) AS repayment_date,
       COALESCE(
         MAX(
           CASE
             WHEN r.status = 'pending' AND r.due_date < CURDATE()
             THEN DATEDIFF(CURDATE(), r.due_date)
             ELSE 0
           END
         ), 0
       ) AS max_dpd_days
     FROM ${TABLES.LOAN_APPLICATIONS} la
     LEFT JOIN ${TABLES.REPAYMENTS} r ON r.loan_application_id = la.id
     WHERE la.user_id = ?
     GROUP BY la.id
     ORDER BY la.created_at DESC`,
    [appRow.user_id]
  );

  const rows = (loans || []).map((loan) => ({
    ...loan,
    max_dpd_days: Number(loan.max_dpd_days) || 0,
    is_current: Number(loan.id) === Number(applicationId),
  }));

  const summary = rows.reduce(
    (acc, loan) => {
      const status = String(loan.application_status || '').toLowerCase();
      acc.total += 1;
      if (loan.disbursed_at) acc.disbursed += 1;
      if (LOAN_HISTORY_CLOSED_STATUSES.has(status)) acc.closed += 1;
      if (LOAN_HISTORY_ACTIVE_STATUSES.has(status)) acc.active += 1;
      return acc;
    },
    { total: 0, disbursed: 0, closed: 0, active: 0 }
  );

  return {
    currentApplicationId: applicationId,
    loans: rows,
    summary,
  };
}

module.exports = {
  getDocumentsSection,
  getKycSection,
  getBankSection,
  getJourneySection,
  getLoanHistorySection,
  presentApplicantJourney,
  isFeeBreakdownStale,
  recomputeFeeBreakdown,
  buildEmploymentFromUanRow,
  loadEmploymentForApplication,
};
