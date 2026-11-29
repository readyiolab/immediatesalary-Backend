const documentService = require('../services/documentService');
const documentZipJobService = require('../services/documentZipJobService');
const fs = require('fs');
const { successResponse, createdResponse, errorResponse, serverError } = require('../../../utils/common/helpers');
const { withRetry } = require('../../../utils/infra/retry');
const axios = require('axios');
const crypto = require('crypto');
const { generatePdfFromHtml } = require('../../../services/infra/pdfService');
const { getSanctionLetterTemplate } = require('../../../templates/sanctionLetterTemplate');
const { getLoanAgreementTemplate } = require('../../../templates/loanAgreementTemplate');
const { getCAMTemplate } = require('../../../templates/camTemplate');
const db = require('../../../config/database');
const moment = require('moment');
const s3Service = require('../../../services/infra/s3Service');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');
const { publicLoanRef } = require('../../../utils/identity/customerIdentity');

const { urlSigningSecret: URL_SIGNING_SECRET } = require('../../../config/dotenvConfig');
if (!URL_SIGNING_SECRET) {
  throw new Error('URL_SIGNING_SECRET is required (set in environment or use development defaults via dotenvConfig)');
}

async function loadApplicationByRef(applicationRef) {
  try {
    const id = await resolveApplicationRef(applicationRef);
    const { getLoanTerms } = require('../../../config/loanTermsDefaults');
    const application = await db.queryAll(
      `SELECT la.*
       FROM tbl_loan_applications la
       WHERE la.id = ?`,
      [id]
    );
    if (!application || application.length === 0) return null;
    const row = application[0];
    const terms = getLoanTerms();
    row.product_name = terms.scheme_name;
    row.product_code = terms.scheme_code;
    return row;
  } catch (err) {
    if (err && err.message === 'Application not found') return null;
    throw err;
  }
}

exports.generateSanctionLetter = async (req, res) => {
  try {
    const { applicationId } = req.params;

    const appData = await loadApplicationByRef(applicationId);
    if (!appData) {
      return errorResponse(res, 'Application not found', 404);
    }

    // Fetch User Profile for Name and Address
    const user = await db.queryAll(
      'SELECT full_name, current_address, city, state, pincode FROM tbl_user_profiles WHERE user_id = ?',
      [appData.user_id]
    );

    const applicantName = user[0]?.full_name || 'Valued Customer';
    const address = user[0]?.current_address || '';
    const city = user[0]?.city || '';
    const state = user[0]?.state || '';
    const pincode = user[0]?.pincode || '';
    const fullAddress = [address, city, state, pincode].filter(Boolean).join(', ');

    // Prepare Data for Template
    const loanAmount = Number(appData.approved_amount || appData.principal_amount || 0);
    const tenureDays = Number(appData.tenure_days || 30);
    const dailyInterestRate = Number(appData.applied_interest_rate_daily || appData.interest_rate_per_day || 0.1);
    const annualizedRate = (dailyInterestRate * 365).toFixed(3);

    // Parse Fees with safe defaults and object support
    let fees = [];
    let rawFees = null;
    try {
      rawFees = appData.fee_breakdown;
      if (typeof rawFees === 'string') {
        try { rawFees = JSON.parse(rawFees); } catch (e) { rawFees = []; }
      }

      if (rawFees && rawFees._calculated && Array.isArray(rawFees._calculated.fee_breakdown)) {
        fees = rawFees._calculated.fee_breakdown;
      } else if (rawFees && rawFees._calculated && Array.isArray(rawFees._calculated.fee_details)) {
        fees = rawFees._calculated.fee_details;
      } else if (Array.isArray(rawFees)) {
        fees = rawFees;
      } else if (typeof rawFees === 'object' && rawFees !== null) {
        fees = Object.entries(rawFees)
          .filter(([k]) => !k.startsWith('_'))
          .map(([code, val]) => {
            const isAmount = ['processingFee', 'kycVerificationFee', 'onBoardingFee', 'platformFee', 'totalFees', 'gst', 'totalDeductible', 'netDisbursedAmount', 'totalInterest', 'totalRepayable'].includes(code);
            return {
              fee_code: code,
              fee_percent: isAmount ? 0 : Number(val),
              fee_amount: isAmount ? Number(val) : (loanAmount * parseFloat(val)) / 100
            };
          });
      }
    } catch (e) {
      console.error("Fee parse error", e);
    }

    const getFee = (code, altCode) => {
      const f = fees.find(i => i.fee_code === code || i.fee_code === altCode);
      if (f) {
        if (f.fee_amount !== undefined && f.fee_amount !== null) return Number(f.fee_amount);
        if (f.fee_percent !== undefined && f.fee_percent !== null) return (loanAmount * Number(f.fee_percent)) / 100;
      }
      
      const getVal = (...keys) => {
        for (const key of keys) {
          if (rawFees && rawFees[key] !== undefined && rawFees[key] !== null) {
            return Number(rawFees[key]);
          }
        }
        return 0;
      };

      if (code === 'process_fee' || altCode === 'processing_fee') {
        return getVal('processingFee', 'processing_fee', 'process_fee', 'processingFeeAmt');
      } else if (code === 'platform_fee') {
        return getVal('platformFee', 'platform_fee', 'platformFeeAmt');
      } else if (code === 'verification_charges' || altCode === 'kyc_fee') {
        return getVal('kycVerificationFee', 'kyc_verification_fee', 'verificationCharges', 'verification_charges', 'kyc_fee', 'kycVerificationFeeAmt');
      } else if (code === 'convenience_charges' || altCode === 'onboarding_fee') {
        return getVal('onBoardingFee', 'onboarding_fee', 'convenienceCharges', 'convenience_charges', 'onBoardingFeeAmt');
      }

      return 0;
    };

    const processingFee = getFee('process_fee', 'processing_fee');
    const verificationCharges = getFee('verification_charges', 'kyc_fee');
    const platformFee = getFee('platform_fee');
    const convenienceCharges = getFee('convenience_charges', 'onboarding_fee');

    const calc = rawFees && rawFees._calculated && typeof rawFees._calculated === 'object'
      ? rawFees._calculated
      : null;

    // Prefer stored offer totals so the letter matches send-offer exactly
    const totalFees = calc?.total_fees != null
      ? Number(calc.total_fees)
      : (processingFee + verificationCharges + platformFee + convenienceCharges);
    const gst = calc?.gst_on_fees != null ? Number(calc.gst_on_fees) : totalFees * 0.18;
    const totalDeductible = calc?.total_deductions != null
      ? Number(calc.total_deductions)
      : (Number(appData.total_deductions) || (totalFees + gst));
    const netDisbursement = calc?.disbursement_amount != null
      ? Number(calc.disbursement_amount)
      : (Number(appData.disbursement_amount) || (loanAmount - totalDeductible));
    const totalInterest = calc?.interest_amount != null
      ? Number(calc.interest_amount)
      : ((loanAmount * dailyInterestRate * tenureDays) / 100);
    const totalRepayment = calc?.total_repayment != null
      ? Number(calc.total_repayment)
      : (Number(appData.total_repayment_amount) || (loanAmount + totalInterest));

    const productName = appData.product_name
      || calc?.product_name
      || null;

    const templateData = {
      sanctionDate: new Date(appData.approved_at || appData.offer_sent_at || appData.created_at || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
      applicantName,
      applicationNumber: publicLoanRef(appData) || `APP-${appData.id}`,
      loanAccountNumber: appData.loan_account_number || null,
      leadId: appData.lead_id || null,
      productName,
      loanAmount: loanAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      dailyInterestRate: dailyInterestRate.toFixed(3),
      tenureDays,
      interestAmount: totalInterest.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      totalRepayment: totalRepayment.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      processingFee: processingFee.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      verificationCharges: verificationCharges.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      platformFee: platformFee.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      convenienceCharges: convenienceCharges.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      totalFees: totalFees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      gstAmount: gst.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      totalDeductible: totalDeductible.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      netDisbursement: netDisbursement.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      repaymentDate: appData.due_date
        ? new Date(appData.due_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
        : new Date(Date.now() + tenureDays * 24 * 60 * 60 * 1000).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
      websiteUrl: 'https://immediatesalary.com',
      address: fullAddress,
    };

    const htmlContent = getSanctionLetterTemplate(templateData);
    console.log('Generating PDF for application:', applicationId);

    let pdfBuffer;
    try {
      pdfBuffer = await generatePdfFromHtml(htmlContent);
    } catch (pdfError) {
      console.error('Puppeteer Service Error:', pdfError);
      throw pdfError;
    }

    console.log('PDF Generated Successfully. Buffer Size:', pdfBuffer ? pdfBuffer.length : 'NULL');

    if (!pdfBuffer || pdfBuffer.length === 0) {
      throw new Error('Generated PDF buffer is empty');
    }

    const finalBuffer = Buffer.from(pdfBuffer);

    const downloadFilename = (appData.loan_account_number || appData.lead_id)
      ? `Sanction_Letter_${appData.loan_account_number || appData.lead_id}.pdf`
      : `Sanction_Letter_APP_${appData.id}.pdf`;

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Length': finalBuffer.length,
      'Content-Disposition': `inline; filename="${downloadFilename}"`,
      'Content-Transfer-Encoding': 'binary',
      'Cache-Control': 'no-cache'
    });

    res.end(finalBuffer);

  } catch (error) {
    console.error('Generate Sanction Letter Error Detailed:', error);
    return serverError(res, error);
  }
};

exports.uploadBankStatement = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await documentService.uploadBankStatement(userId, req.file, req.body);
    return successResponse(res, 'Bank statement uploaded successfully', result);
  } catch (error) {
    if (error.message.includes('required')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.getBankStatementStatus = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await documentService.getBankStatementStatus(userId);
    return successResponse(res, 'Bank statement status', result);
  } catch (error) {
    return serverError(res, error);
  }
};

function resolveDocumentUserId(req) {
  let userId = req.user.userId || req.user.id;
  const targetUserId = req.body?.targetUserId || req.query?.targetUserId;
  if (targetUserId && (req.user.isAdmin || req.admin)) {
    userId = parseInt(targetUserId, 10);
  }
  return userId;
}

/**
 * Customer starts Digitap Account Aggregator consent for their application.
 * POST /documents/aa/initiate  body: { applicationId }
 */
exports.initiateCustomerAa = async (req, res) => {
  try {
    const userId = resolveDocumentUserId(req);
    const applicationId = req.body?.applicationId || req.body?.loanApplicationId || req.query?.applicationId;
    if (!applicationId) {
      return errorResponse(res, 'applicationId is required', 400);
    }
    const creditDecisionService = require('../../credit-decision/services/creditDecisionService');
    const data = await creditDecisionService.initiateAaForCustomer(userId, applicationId, {
      sendEmail: false,
    });
    return successResponse(res, 'Bank connect link ready', data);
  } catch (error) {
    if (error.statusCode === 404 || error.message === 'Application not found') {
      return errorResponse(res, 'Application not found', 404);
    }
    if (error.code === 'AA_NOT_LIVE') {
      return errorResponse(res, error.message, 503);
    }
    return errorResponse(res, error.message || 'Failed to start bank connect', error.httpStatus || 400);
  }
};

/**
 * Customer AA consent / report status (also persists bank row when report ready).
 * GET /documents/aa/status?applicationId=
 */
exports.getCustomerAaStatus = async (req, res) => {
  try {
    const userId = resolveDocumentUserId(req);
    const applicationId = req.query?.applicationId || req.query?.loanApplicationId || req.body?.applicationId;
    if (!applicationId) {
      return errorResponse(res, 'applicationId is required', 400);
    }
    const creditDecisionService = require('../../credit-decision/services/creditDecisionService');
    const data = await creditDecisionService.getAaStatusForCustomer(userId, applicationId);
    return successResponse(res, 'AA status', data);
  } catch (error) {
    if (error.statusCode === 404 || error.message === 'Application not found') {
      return errorResponse(res, 'Application not found', 404);
    }
    return serverError(res, error);
  }
};

exports.generateCAM = async (req, res) => {
  try {
    const { applicationId } = req.params;

    // 1. Fetch Application Details (supports lead_id / LAN / numeric id)
    const app = await loadApplicationByRef(applicationId);
    if (!app) {
      return errorResponse(res, 'Application not found', 404);
    }

    // 2. Fetch User & Profile Details
    const user = await db.queryAll(`SELECT mobile, email FROM tbl_users WHERE id = ?`, [app.user_id]);
    const profile = await db.queryAll(`SELECT * FROM tbl_user_profiles WHERE user_id = ?`, [app.user_id]);
    const userData = user[0] || {};
    const prof = profile[0] || {};

    // 3. Fetch Bank & KYC Details
    const bank = await db.queryAll(`SELECT * FROM tbl_disbursal_bank_details WHERE user_id = ?`, [app.user_id]);
    const bankData = bank[0] || {};
    const kyc = await db.queryAll(`SELECT * FROM tbl_ekyc_verifications WHERE user_id = ?`, [app.user_id]);
    const kycData = kyc[0] || {};

    // 4. Fetch References
    const refs = await db.queryAll(`SELECT * FROM tbl_reference_details WHERE loan_application_id = ? OR user_id = ?`, [app.id, app.user_id]);
    const ref1 = refs[0] || {};
    const ref2 = refs[1] || {};

    // 5. Calculate Fees (Matches Sanction Letter Logic)
    const loanAmount = Number(app.approved_amount || app.principal_amount || 0);

    let fees = [];
    let rawFees = null;
    try {
      rawFees = app.fee_breakdown;
      if (typeof rawFees === 'string') {
        try { rawFees = JSON.parse(rawFees); } catch (e) { rawFees = []; }
      }

      if (rawFees && rawFees._calculated && Array.isArray(rawFees._calculated.fee_breakdown)) {
        fees = rawFees._calculated.fee_breakdown;
      } else if (rawFees && rawFees._calculated && Array.isArray(rawFees._calculated.fee_details)) {
        fees = rawFees._calculated.fee_details;
      } else if (Array.isArray(rawFees)) {
        fees = rawFees;
      } else if (typeof rawFees === 'object' && rawFees !== null) {
        fees = Object.entries(rawFees)
          .filter(([k]) => !k.startsWith('_'))
          .map(([code, val]) => {
            const isAmount = ['processingFee', 'kycVerificationFee', 'onBoardingFee', 'platformFee', 'totalFees', 'gst', 'totalDeductible', 'netDisbursedAmount', 'totalInterest', 'totalRepayable'].includes(code);
            return {
              fee_code: code,
              fee_percent: isAmount ? 0 : Number(val),
              fee_amount: isAmount ? Number(val) : (loanAmount * parseFloat(val)) / 100
            };
          });
      }
    } catch (e) {
      console.error("Fee parse error in CAM:", e);
    }

    const getFee = (code, altCode) => {
      const f = fees.find(i => i.fee_code === code || i.fee_code === altCode);
      if (f) {
        if (f.fee_amount !== undefined && f.fee_amount !== null) return Number(f.fee_amount);
        if (f.fee_percent !== undefined && f.fee_percent !== null) return (loanAmount * Number(f.fee_percent)) / 100;
      }
      
      const getVal = (...keys) => {
        for (const key of keys) {
          if (rawFees && rawFees[key] !== undefined && rawFees[key] !== null) {
            return Number(rawFees[key]);
          }
        }
        return 0;
      };

      if (code === 'process_fee' || altCode === 'processing_fee') {
        return getVal('processingFee', 'processing_fee', 'process_fee', 'processingFeeAmt');
      } else if (code === 'platform_fee') {
        return getVal('platformFee', 'platform_fee', 'platformFeeAmt');
      } else if (code === 'verification_charges' || altCode === 'kyc_fee') {
        return getVal('kycVerificationFee', 'kyc_verification_fee', 'verificationCharges', 'verification_charges', 'kyc_fee', 'kycVerificationFeeAmt');
      } else if (code === 'convenience_charges' || altCode === 'onboarding_fee') {
        return getVal('onBoardingFee', 'onboarding_fee', 'convenienceCharges', 'convenience_charges', 'onBoardingFeeAmt');
      }

      return 0;
    };

    const processingFee = getFee('process_fee', 'processing_fee');
    const verificationCharges = getFee('verification_charges', 'kyc_fee');
    const platformFee = getFee('platform_fee');
    const convenienceCharges = getFee('convenience_charges', 'onboarding_fee');

    const totalFees = processingFee + verificationCharges + platformFee + convenienceCharges;
    const gst = totalFees * 0.18;
    const totalDeductible = totalFees + gst;
    // If needed, include GST in displayed total or keep as sum of fees. 
    // Usually CAM shows "Processing Fees" as the sum of all charges or just the processing fee.
    // Based on user report "Processing Fees 0", likely expects the total charges.
    // Let's use totalFees (sum of all component fees) for "Processing Fees" display

    // 6. Prepare data for template
    const camData = {
      applicationNumber: publicLoanRef(app) || `APP-${app.id}`,
      todayDate: moment().format('DD-MM-YYYY'),
      fullName: prof.full_name || 'N/A',
      panNumber: prof.pancard || 'N/A',
      dob: prof.dob ? moment(prof.dob).format('DD-MM-YYYY') : 'N/A',
      gender: prof.gender || 'N/A',
      personalEmail: prof.personal_email || userData.email || 'N/A',
      mobile: prof.mobile || userData.mobile || 'N/A',

      employmentType: prof.employment_type || 'N/A',
      employerName: prof.company_name || 'N/A',
      monthlySalary: prof.net_monthly_income ? Number(prof.net_monthly_income).toLocaleString('en-IN') : '0',
      experienceYears: prof.work_experience_years || (prof.work_experience_start_date ? moment().diff(moment(prof.work_experience_start_date), 'years') : '0'),
      experienceMonths: prof.work_experience_months || (prof.work_experience_start_date ? moment().diff(moment(prof.work_experience_start_date), 'months') % 12 : '0'),
      pincode: prof.pincode || 'N/A',
      // Always use profile address as single source of truth (updated by eKYC sync)
      address: [prof.current_address || prof.address, prof.city, prof.state, prof.pincode].filter(Boolean).join(', ') || 'N/A',

      aadhaarNumber: kycData.aadhaar_number || 'N/A',
      bankName: bankData.bank_name || 'N/A',
      accountNumber: bankData.account_number || 'N/A',
      ifscCode: bankData.ifsc_code || 'N/A',
      accountType: bankData.account_type || 'N/A',
      accountHolderName: bankData.account_holder_name || 'N/A',

      ref1Name: ref1.reference_name || 'N/A',
      ref1Mobile: ref1.reference_mobile || 'N/A',
      ref1Relationship: ref1.relationship || 'N/A',
      ref2Name: ref2.reference_name || 'N/A',
      ref2Mobile: ref2.reference_mobile || 'N/A',
      ref2Relationship: ref2.relationship || 'N/A',

      approvedAmount: loanAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
      tenureDays: app.tenure_days || 30, // Default to 30 if missing
      dailyInterestRate: app.applied_interest_rate_daily || app.interest_rate_per_day || 0.1, // Fallback
      processingFee: processingFee.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
      verificationCharges: verificationCharges.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
      platformFee: platformFee.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
      convenienceCharges: convenienceCharges.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
      gst: gst.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
      totalFees: totalFees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
      totalDeductible: totalDeductible.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
      upiId: bankData.upi_id || 'N/A'
    };

    const html = getCAMTemplate(camData);
    console.log('Generating CAM PDF for application:', applicationId);

    const pdfBuffer = await generatePdfFromHtml(html);
    if (!pdfBuffer || pdfBuffer.length === 0) {
      throw new Error('Generated PDF buffer is empty');
    }

    const finalBuffer = Buffer.from(pdfBuffer);
    const downloadFilename = `CAM_${camData.applicationNumber}.pdf`;

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Length': finalBuffer.length,
      'Content-Disposition': `attachment; filename="${downloadFilename}"`,
      'Cache-Control': 'no-cache'
    });

    return res.send(finalBuffer);
  } catch (error) {
    console.error('CAM Generation Error:', error);
    return serverError(res, error);
  }
};

exports.generateLoanAgreement = async (req, res) => {
  try {
    const { applicationId } = req.params;

    const appData = await loadApplicationByRef(applicationId);
    if (!appData) {
      return errorResponse(res, 'Application not found', 404);
    }

    // Fetch User Profile for Name and Address
    const user = await db.queryAll(
      'SELECT full_name, current_address, city, state, pincode FROM tbl_user_profiles WHERE user_id = ?',
      [appData.user_id]
    );

    const applicantName = user[0]?.full_name || 'Valued Customer';
    const address = [user[0]?.current_address, user[0]?.city, user[0]?.state, user[0]?.pincode].filter(Boolean).join(', ');

    // Prepare Data for Template
    const loanAmount = Number(appData.approved_amount || appData.principal_amount || 0);
    const dailyInterestRate = Number(appData.applied_interest_rate_daily || appData.interest_rate_per_day || 0.1);
    const tenureDays = Number(appData.tenure_days || 30);

    // Repayment calc
    const totalInterest = (loanAmount * dailyInterestRate * tenureDays) / 100;
    const totalRepayment = loanAmount + totalInterest;

    const templateData = {
      sanctionDate: new Date(appData.approved_at || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
      repaymentDate: appData.due_date ? new Date(appData.due_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'N/A',
      applicantName,
      address,
      applicationNumber: publicLoanRef(appData) || `APP-${appData.id}`,
      loanAccountNumber: appData.loan_account_number || null,
      leadId: appData.lead_id || null,
      loanAmount: loanAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
      dailyInterestRate,
      tenureDays,
      totalRepayment: totalRepayment.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
      ipAddress: req.ip || 'Recorded',
      websiteUrl: 'https://immediatesalary.com'
    };

    // Generate HTML
    const htmlContent = getLoanAgreementTemplate(templateData);

    // Convert HTML to PDF
    const pdfBuffer = await generatePdfFromHtml(htmlContent);

    // Set Response Headers
    const agreementRef =
      templateData.loanAccountNumber ||
      templateData.leadId ||
      `APP_${appData.id}`;
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Length': pdfBuffer.length,
      'Content-Disposition': `inline; filename="Loan_Agreement_${agreementRef}.pdf"`,
      'Cache-Control': 'no-cache'
    });

    return res.send(pdfBuffer);

  } catch (error) {
    console.error('Loan Agreement Generation Error:', error);
    return serverError(res, error);
  }
};

exports.uploadSalarySlip = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await documentService.uploadSalarySlip(userId, req.file, req.body);
    return successResponse(res, 'Salary slip uploaded successfully', result);
  } catch (error) {
    if (error.message.includes('required')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.getSalarySlips = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { loanApplicationId } = req.query;
    const result = await documentService.getSalarySlips(userId, loanApplicationId);
    return successResponse(res, 'Salary slips fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.uploadResidenceProof = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await documentService.uploadResidenceProof(userId, req.files, req.body);
    return createdResponse(res, 'Residence proof uploaded', result);
  } catch (error) {
    if (error.message.includes('required') || error.message.includes('already uploaded')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.getResidenceProofs = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await documentService.getResidenceProofs(userId);
    return successResponse(res, 'Residence proofs fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.deleteResidenceProof = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { proofId } = req.params;
    await documentService.deleteResidenceProof(userId, proofId);
    return successResponse(res, 'Residence proof deleted');
  } catch (error) {
    if (error.message.includes('not found')) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.addReference = async (req, res) => {
  try {
    let userId = req.user.userId;

    if (req.user.isAdmin) {
      const targetUserId = req.body.targetUserId || req.body.userId || req.query.targetUserId;
      if (targetUserId) {
        userId = parseInt(targetUserId, 10);
      } else if (req.body.loan_application_id) {
        const app = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [req.body.loan_application_id]);
        if (app) userId = app.user_id;
      }
    }

    const result = await documentService.addReference(userId, req.body);
    return createdResponse(res, 'Reference added', result);
  } catch (error) {
    const errorMsg = error.message || '';

    // Structured error handling for reference validation failures
    let structuredErrors = null;
    if (errorMsg.includes('Reference 1')) {
      const inAppReuse =
        errorMsg.includes('already used in your application') || errorMsg.includes('own mobile');
      structuredErrors = [{
        path: 'ref1Mobile',
        msg: inAppReuse
          ? 'This number is already used in your application (e.g. eligibility mobile). Use a different contact.'
          : 'This mobile number is already registered as an Immediate Salary customer. Please provide a different contact.',
      }];
    } else if (errorMsg.includes('Reference 2')) {
      const inAppReuse =
        errorMsg.includes('already used in your application') || errorMsg.includes('own mobile');
      structuredErrors = [{
        path: 'ref2Mobile',
        msg: inAppReuse
          ? 'This number is already used in your application (e.g. eligibility mobile). Use a different contact.'
          : 'This mobile number is already registered as an Immediate Salary customer. Please provide a different contact.',
      }];
    } else if (
      errorMsg.includes('must be different') ||
      errorMsg.includes('cannot be the same')
    ) {
      structuredErrors = [{ path: 'ref2Mobile', msg: 'Reference mobile numbers must be different from each other' }];
    } else if (errorMsg.includes('already used in your application')) {
      const isRef2 = errorMsg.includes('Reference 2');
      structuredErrors = [{
        path: isRef2 ? 'ref2Mobile' : 'ref1Mobile',
        msg: 'This number is already used in your application. Use a different contact number.',
      }];
    }

    if (error.isUserError || error.statusCode === 400 || structuredErrors) {
      const friendlyErrors = structuredErrors;
      const topMessage = friendlyErrors && friendlyErrors.length > 0
        ? 'Please fix the highlighted errors below'
        : (error.message || 'Invalid reference data');

      return errorResponse(res, topMessage, 400, friendlyErrors);
    }
    return serverError(res, error);
  }
};

exports.getReferences = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await documentService.getReferences(userId);
    return successResponse(res, 'References fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.deleteReference = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { referenceId } = req.params;
    await documentService.deleteReference(userId, referenceId);
    return successResponse(res, 'Reference deleted');
  } catch (error) {
    // Handle not-found errors using error properties instead of string matching
    if (error.isNotFound || error.statusCode === 404) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.addDisbursalBankDetails = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await documentService.addDisbursalBankDetails(userId, req.body);
    return successResponse(res, 'Bank details added', result);
  } catch (error) {
    // Handle user-facing errors (invalid IFSC, validation failures)
    if (error.isUserError || error.statusCode === 400 || error.message.includes('Invalid')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.getDisbursalBankDetails = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await documentService.getDisbursalBankDetails(userId);
    return successResponse(res, result.status === 'not_added' ? 'Bank details' : 'Bank details fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

// ==========================================
// DIRECT UPLOAD SAVE ENDPOINTS
// Accept { url, publicId } after client uploads to S3
// ==========================================

/**
 * Save bank statement after direct S3 upload
 * Body: { url, publicId, fileFormat, bankName, accountNumber, ifscCode, ... }
 */
exports.saveBankStatement = async (req, res) => {
  try {
    const { url, publicId, fileFormat, ...statementData } = req.body;
    let userId = req.user.userId || req.user.id;

    // Correctly resolve userId for admins in Assisted Mode
    if (req.user.isAdmin) {
      const targetUserId = req.body.targetUserId || req.query.targetUserId;
      if (targetUserId) {
        userId = parseInt(targetUserId, 10);
      } else if (statementData.loanApplicationId) {
        const app = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [statementData.loanApplicationId]);
        if (app) userId = app.user_id;
      }
    }

    if (!url || !publicId) {
      return errorResponse(res, 'url and publicId are required', 400);
    }

    try {
      s3Service.validateOwnedStorageUrl(url);
    } catch (validationError) {
      return errorResponse(res, validationError.message, 400);
    }

    const file = {
      path: url,
      filename: publicId,
      mimetype: fileFormat || 'application/pdf',
    };

    const result = await documentService.uploadBankStatement(userId, file, statementData);
    return successResponse(res, 'Bank statement saved successfully', result);
  } catch (error) {
    if (error.message.includes('required')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

/**
 * Save salary slip after direct S3 upload
 * Body: { url, publicId, fileFormat, loanApplicationId, monthTag }
 */
exports.saveSalarySlip = async (req, res) => {
  try {
    const { url, publicId, fileFormat, ...slipData } = req.body;
    let userId = req.user.userId || req.user.id;

    // Correctly resolve userId for admins in Assisted Mode
    if (req.user.isAdmin) {
      const targetUserId = req.body.targetUserId || req.query.targetUserId;
      if (targetUserId) {
        userId = parseInt(targetUserId, 10);
      } else if (slipData.loanApplicationId) {
        const app = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [slipData.loanApplicationId]);
        if (app) userId = app.user_id;
      }
    }

    if (!url || !publicId) {
      return errorResponse(res, 'url and publicId are required', 400);
    }

    try {
      s3Service.validateOwnedStorageUrl(url);
    } catch (validationError) {
      return errorResponse(res, validationError.message, 400);
    }

    const file = {
      path: url,
      filename: publicId,
      mimetype: fileFormat || 'application/pdf',
    };

    const result = await documentService.uploadSalarySlip(userId, file, slipData);
    return successResponse(res, 'Salary slip saved successfully', result);
  } catch (error) {
    if (error.message.includes('required')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

/**
 * Save residence proof after direct S3 upload
 * Body: { documents: [{ url, publicId, fileFormat }], loanApplicationId, documentTypes }
 */
exports.saveResidenceProof = async (req, res) => {
  try {
    const { documents, ...proofData } = req.body;

    // Resolve the actual user_id
    // - Normal user: req.user.userId (from user JWT)
    // - Admin assisted mode: look up user_id from targetUserId or loanApplicationId
    let userId = req.user.userId || req.user.id;

    if (req.user.isAdmin) {
      const targetUserId = req.body.targetUserId || req.query.targetUserId;
      if (targetUserId) {
        userId = parseInt(targetUserId, 10);
      } else {
        const loanAppId = proofData.loanApplicationId || req.body.loanApplicationId;
        if (loanAppId) {
          const app = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [loanAppId]);
          if (app) userId = app.user_id;
        }
      }
    }

    if (!userId || Number.isNaN(Number(userId))) {
      return errorResponse(res, 'User not authenticated or application not found', 401);
    }

    if (!documents || !Array.isArray(documents) || documents.length === 0) {
      return errorResponse(res, 'documents array is required', 400);
    }

    const files = documents.map((doc) => {
      if (!doc.url || !doc.publicId) {
        throw new Error('Each document must include url and publicId');
      }
      s3Service.validateOwnedStorageUrl(doc.url);
      // F7: enforce authenticated customer folder ownership
      s3Service.assertUserCanAccessObject(userId, doc.url);
      return {
        path: doc.url,
        filename: doc.publicId,
        mimetype: doc.fileFormat || 'image/jpeg',
        contentHash: doc.contentHash || doc.content_hash || null,
      };
    });

    const result = await documentService.uploadResidenceProof(userId, files, proofData);
    return createdResponse(res, 'Residence proof saved', result);
  } catch (error) {
    if (error.message.includes('required') || error.message.includes('already uploaded')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.getDocumentVault = async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await documentService.getDocumentVault(userId);
    return successResponse(res, 'Document vault fetched', result);
  } catch (error) {
    return serverError(res, error);
  }
};

/**
 * Queue a ZIP of all application documents. The file is built by the worker.
 */
exports.downloadAllDocuments = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.set('Pragma', 'no-cache');
    const application = await loadZipApplication(req, res, req.params.applicationId);
    if (!application) return;
    const isAdmin = !!(req.admin || req.user?.isAdmin);
    const job = await documentZipJobService.enqueueZipJob({
      applicationId: application.id,
      adminId: isAdmin ? (req.admin?.id || req.user?.id || null) : null,
      userId: isAdmin ? null : (req.user?.userId || req.user?.id || null),
    });
    return successResponse(res, 'Document ZIP queued', job);
  } catch (error) {
    if (error.statusCode) return errorResponse(res, error.message, error.statusCode);
    return serverError(res, error);
  }
};

exports.getDocumentZipJob = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.set('Pragma', 'no-cache');
    const application = await loadZipApplication(req, res, req.params.applicationId);
    if (!application) return;
    const job = await documentZipJobService.getZipJob(req.params.jobId);
    if (!job || Number(job.loan_application_id) !== Number(application.id)) {
      return errorResponse(res, 'ZIP job not found', 404);
    }
    if (!documentZipJobService.canReadZipJob(job, application, req)) {
      return errorResponse(res, 'Access denied', 403);
    }
    // If still queued (or stuck processing), kick in-process build so the UI can leave "Queued…"
    documentZipJobService.ensureZipJobProgressing(job);
    return successResponse(res, 'Document ZIP status', documentZipJobService.jobView(job));
  } catch (error) {
    return serverError(res, error);
  }
};

exports.downloadDocumentZipJob = async (req, res) => {
  try {
    const application = await loadZipApplication(req, res, req.params.applicationId);
    if (!application) return;
    const job = await documentZipJobService.getZipJob(req.params.jobId);
    if (!job || Number(job.loan_application_id) !== Number(application.id)) {
      return errorResponse(res, 'ZIP job not found', 404);
    }
    if (!documentZipJobService.canReadZipJob(job, application, req)) {
      return errorResponse(res, 'Access denied', 403);
    }
    if (job.expires_at && new Date(job.expires_at).getTime() < Date.now()) {
      return errorResponse(res, 'ZIP download has expired', 410);
    }
    if (job.status !== 'completed' || !job.file_path || !fs.existsSync(job.file_path)) {
      return errorResponse(res, 'ZIP is not ready', 409);
    }

    const stat = fs.statSync(job.file_path);
    const fileName = job.file_name || 'documents.zip';
    const downloadStartedAt = Date.now();

    // Prevent proxy buffering and double-compression issues on zip files
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Cache-Control', 'private, no-cache, no-transform');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    // Stream with 256 KB chunks for high throughput and minimal event-loop tick overhead
    const fileStream = fs.createReadStream(job.file_path, { highWaterMark: 256 * 1024 });

    fileStream.on('error', (err) => {
      console.error('[DocumentZip] File stream error:', err.message);
      if (!res.headersSent) {
        return serverError(res, err);
      }
      res.destroy(err);
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        console.warn('[DocumentZip] Client disconnected during download:', { jobId: job.id });
        fileStream.destroy();
      }
    });

    res.once('finish', () => {
      console.info('[DocumentZip] File delivered', JSON.stringify({
        jobId: job.id,
        bytes: stat.size,
        transferMs: Date.now() - downloadStartedAt,
      }));
    });

    fileStream.pipe(res);
    return;
  } catch (error) {
    if (res.headersSent) return res.destroy(error);
    return serverError(res, error);
  }
};

async function loadZipApplication(req, res, applicationRef) {
  if (!applicationRef) {
    errorResponse(res, 'Application ID is required', 400);
    return null;
  }
  let resolvedId;
  try {
    resolvedId = await resolveApplicationRef(applicationRef);
  } catch (err) {
    if (err && err.message === 'Application not found') {
      errorResponse(res, 'Application not found', 404);
      return null;
    }
    throw err;
  }
  const application = await db.select(
    'tbl_loan_applications',
    'id, user_id, lead_id, loan_account_number',
    'id = ?',
    [resolvedId]
  );
  if (!application) {
    errorResponse(res, 'Application not found', 404);
    return null;
  }
  const isAdmin = !!(req.admin || req.user?.isAdmin);
  if (!isAdmin) {
    const userId = req.user?.userId || req.user?.id;
    if (!userId || Number(application.user_id) !== Number(userId)) {
      errorResponse(res, 'Access denied: You do not own this application', 403);
      return null;
    }
  }
  return application;
}

// Download document with proper headers for PDF/image files
exports.downloadDocument = async (req, res) => {
  try {
    const { documentType, applicationNumber } = req.params;
    const { url, format, expires, sig } = req.query;

    if (!url || url === 'undefined' || url === 'null') {
      return errorResponse(res, 'Document URL is required', 400);
    }

    // ── Security: Validate access ──
    // Option 1: User/Admin is authenticated (with ownership + S3 key checks below)
    // Option 2: Request has valid signed URL token (HMAC binds url)
    const isAdmin = !!(req.admin || req.user?.isAdmin);
    const isAuthenticated = !!(req.user || req.admin);
    let ownerUserId = null;

    if (!isAuthenticated) {
      if (!expires || !sig) {
        return errorResponse(res, 'Authentication required or signed URL token missing', 401);
      }

      const expectedSig = crypto
        .createHmac('sha256', URL_SIGNING_SECRET)
        .update(`${documentType}:${applicationNumber}:${url}:${expires}`)
        .digest('hex');

      if (sig !== expectedSig) {
        return errorResponse(res, 'Invalid signature', 403);
      }

      const expiryTime = parseInt(expires, 10);
      if (isNaN(expiryTime) || Date.now() > expiryTime) {
        return errorResponse(res, 'Signed URL has expired', 403);
      }
    } else if (!isAdmin) {
      // Customers must own a resolvable application — unresolved refs are denied
      let application = null;
      try {
        const appId = await resolveApplicationRef(applicationNumber);
        application = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [appId]);
      } catch (_) {
        application = null;
      }

      if (!application) {
        return errorResponse(res, 'Access denied: application not found', 403);
      }

      const customerUserId = req.user?.userId || req.user?.id;
      if (!customerUserId || Number(application.user_id) !== Number(customerUserId)) {
        return errorResponse(res, 'Access denied: You do not own this application', 403);
      }
      ownerUserId = application.user_id;
    } else if (isAdmin) {
      try {
        const appId = await resolveApplicationRef(applicationNumber);
        const application = await db.select('tbl_loan_applications', 'user_id', 'id = ?', [appId]);
        if (application) ownerUserId = application.user_id;
      } catch (_) {
        /* admin may download by key without resolvable app ref */
      }
    }

    // SSRF: only allow S3 (or legacy Cloudinary) URLs — never proxy arbitrary external URLs
    if (!s3Service.isS3Url(url) && !s3Service.isLegacyCloudinaryUrl(url)) {
      return errorResponse(res, 'Only storage URLs are allowed for document download', 400);
    }

    console.log(`Downloading document: ${documentType} (hint format: ${format || 'none'})`);

    const urlLower = url.toLowerCase();
    const hintFormat = (format || '').toLowerCase();
    const alwaysPdfTypes = ['sanction_letter', 'loan_agreement', 'sanction-letter', 'esign_signed', 'combined_agreement'];
    const isInline = true;

    const resolveContentType = (responseContentType) => {
      let contentType;
      let extension;
      if (alwaysPdfTypes.includes(documentType)) {
        contentType = 'application/pdf';
        extension = 'pdf';
      } else if (hintFormat && hintFormat !== 'null' && hintFormat !== 'undefined') {
        contentType = hintFormat;
        extension = mimeToExtension(contentType);
      } else if (responseContentType && !responseContentType.includes('octet-stream')) {
        contentType = responseContentType.split(';')[0].trim();
        extension = mimeToExtension(contentType);
      } else {
        contentType = detectFromUrl(urlLower, documentType);
        extension = mimeToExtension(contentType);
      }
      return { contentType, extension };
    };

    const safeAppNumber = (applicationNumber && applicationNumber !== 'undefined') ? applicationNumber : 'APP';

    // S3 path: stream to client (no full-file buffer)
    if (s3Service.isS3Url(url)) {
      const key = s3Service.extractKeyFromUrl(url);
      if (!isAdmin && ownerUserId) {
        try {
          s3Service.assertUserCanAccessObject(ownerUserId, key || url);
        } catch (accessErr) {
          return errorResponse(res, accessErr.message || 'Access denied to document', 403);
        }
      } else if (!isAdmin) {
        // Signed URL (HMAC-bound): still require an allowed storage key prefix
        if (!key || !s3Service.isAllowedStorageKey(key)) {
          return errorResponse(res, 'Invalid document storage path', 403);
        }
      }

      const s3Object = await withRetry(
        () => s3Service.getObjectStream(key),
        { maxAttempts: 3, context: 'DocumentDownload:S3Stream' }
      );
      const responseContentType = (s3Object.contentType || '').toLowerCase();
      const { contentType, extension } = resolveContentType(responseContentType);
      const filename = `${documentType}_${safeAppNumber}.${extension}`;

      console.log(`Streaming as: ${contentType}, filename: ${filename}`);

      res.setHeader('Content-Type', contentType);
      if (s3Object.contentLength) {
        res.setHeader('Content-Length', s3Object.contentLength);
      }
      if (s3Object.etag) {
        res.setHeader('ETag', s3Object.etag);
      }
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Disposition', isInline ? `inline; filename="${filename}"` : `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      s3Object.stream.on('error', (err) => {
        console.error('Document stream error:', err.message);
        if (!res.headersSent) {
          return errorResponse(res, 'Failed to stream document', 500);
        }
        res.destroy(err);
      });
      return s3Object.stream.pipe(res);
    }

    // Legacy Cloudinary only (already gated above) — never open proxy to arbitrary hosts
    const response = await withRetry(
      () =>
        axios.get(url, {
          responseType: 'arraybuffer',
          timeout: 30000,
          headers: { Accept: '*/*' },
        }),
      { maxAttempts: 3, context: 'DocumentDownload:LegacyCloudinary' }
    );

    if (!response.data || response.data.length === 0) {
      return errorResponse(res, 'Document is empty or unavailable', 404);
    }

    const buffer = Buffer.from(response.data);
    const responseContentType = (response.headers['content-type'] || '').toLowerCase();
    const { contentType, extension } = resolveContentType(responseContentType);
    const filename = `${documentType}_${safeAppNumber}.${extension}`;

    console.log(`Serving as: ${contentType}, filename: ${filename}, size: ${buffer.length} bytes`);

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('ETag', `W/"${crypto.createHash('md5').update(buffer).digest('hex')}"`);
    res.setHeader('Content-Disposition', isInline ? `inline; filename="${filename}"` : `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    return res.send(buffer);
  } catch (error) {
    console.error('Document Download Error:', {
      message: error.message,
      url: req.query.url,
      documentType: req.params.documentType,
      aclError: error.response?.headers?.['x-cld-error'],
      stack: error.stack
    });

    if (error.response?.status === 404) {
      return errorResponse(res, 'Document not found', 404);
    }

    if (error.code === 'NoSuchKey' || error.code === 'NotFound') {
      return errorResponse(res, 'Document not found in storage', 404);
    }

    if (error.response?.status === 401 && error.response?.headers?.['x-cld-error']?.includes('ACL')) {
      return errorResponse(res, 'Document access restricted. Please contact administrator.', 403);
    }

    if (error.code === 'ECONNABORTED' || error.message.includes('timeout')) {
      return errorResponse(res, 'Document download timeout. Please try again.', 504);
    }

    return serverError(res, error);
  }
};

/**
 * Convert MIME type to file extension
 */
function mimeToExtension(mime) {
  const map = {
    'application/pdf': 'pdf',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
  };
  return map[mime] || 'pdf';
}

/**
 * Detect content type from URL patterns and document type
 */
function detectFromUrl(urlLower, documentType) {
  if (urlLower.match(/\.(jpg|jpeg)(\?|$)/)) return 'image/jpeg';
  if (urlLower.match(/\.png(\?|$)/)) return 'image/png';
  if (urlLower.match(/\.webp(\?|$)/)) return 'image/webp';
  if (urlLower.match(/\.gif(\?|$)/)) return 'image/gif';
  if (urlLower.match(/\.pdf(\?|$)/)) return 'application/pdf';
  if (urlLower.match(/\.mp4(\?|$)/)) return 'video/mp4';

  const isCloudinaryVideo = urlLower.includes('/video/upload/');
  const isCloudinaryRaw = urlLower.includes('/raw/upload/');
  const isCloudinaryImage = urlLower.includes('/image/upload/');

  if (isCloudinaryVideo) return 'video/mp4';
  if (isCloudinaryRaw) return 'application/pdf';
  if (isCloudinaryImage) return 'image/jpeg';

  // Document type based fallbacks
  if (documentType === 'bank_statement' || documentType === 'loan_agreement' || documentType === 'sanction_letter') return 'application/pdf';
  if (documentType === 'selfie') return 'image/jpeg';

  if (documentType.includes('proof') || documentType === 'salary_slip' || documentType === 'repayment_evidence') {
    // These can be either image or PDF — default to image since most users upload photos
    return 'image/jpeg';
  }

  return 'application/pdf';
}

