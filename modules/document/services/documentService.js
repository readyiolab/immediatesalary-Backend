const db = require('../../../config/database');
const { maskAccountNumber, getDbTimestamp, normalizeIndianMobile, isValidIndianMobile } = require('../../../utils/common/helpers');
const { validateIFSC } = require('../../../services/bank/externalApiService');
const rabbitmqService = require('../../../services/infra/rabbitmqService');
const s3Service = require('../../../services/infra/s3Service');
const { updateApplicationStep, STEP_STATUS } = require('../../loan/services/application/loanService');
const {
  autoVerifyMatchingReferences,
  recomputeCustomerReferenceStatus,
} = require('../../loan/services/application/reloanCarryForwardService');
const { isStorageObjectShared } = require('../../../utils/loan/storageSharing');

const moment = require('moment');

// ==========================================
// CONSTANTS
// ==========================================
const TABLES = require('../../../config/tables');
const { publicLoanRef } = require('../../../utils/identity/customerIdentity');

const ANALYSIS_STATUS = {
  PENDING: 'pending',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  FAILED: 'failed'
};

const VERIFICATION_STATUS = {
  PENDING: 'pending',
  VERIFIED: 'verified',
  REJECTED: 'rejected'
};

const PENNY_DROP_STATUS = {
  PENDING: 'pending',
  INITIATED: 'initiated',
  SUCCESS: 'success',
  FAILED: 'failed'
};

const MIN_RESIDENCE_PROOFS = 2;

// ==========================================
// HELPER FUNCTIONS
// ==========================================

/**
 * Simulate bank statement analysis
 */
function simulateBankStatementAnalysis() {
  return {
    avg_monthly_balance: Math.floor(Math.random() * 50000) + 10000,
    total_credits: Math.floor(Math.random() * 200000) + 50000,
    total_debits: Math.floor(Math.random() * 150000) + 40000,
    salary_credits_count: Math.floor(Math.random() * 5) + 1,
    bounce_count: Math.floor(Math.random() * 2)
  };
}

/**
 * Simulate OCR processing
 */
function simulateOCRProcessing() {
  const success = Math.random() > 0.2;
  return {
    success,
    status: success ? 'success' : 'failed',
    verificationStatus: success ? VERIFICATION_STATUS.VERIFIED : VERIFICATION_STATUS.REJECTED,
    rejectionReason: success ? null : 'Not a valid document'
  };
}

/**
 * Simulate penny drop verification
 */
function simulatePennyDrop() {
  return Math.random() > 0.1;
}

// ==========================================
// DOCUMENT SERVICE CLASS
// ==========================================

class DocumentService {
  /**
   * Upload Bank Statement
   */
  async uploadBankStatement(userId, file, statementData) {
    if (!file) {
      throw new Error('Bank statement PDF is required');
    }

    const { bankName, accountNumber, ifscCode, statementPassword, fromDate, toDate, loanApplicationId } = statementData;

    // Check and delete existing statement for THIS application
    const whereClause = loanApplicationId ? 'user_id = ? AND loan_application_id = ?' : 'user_id = ? AND loan_application_id IS NULL';
    const params = loanApplicationId ? [userId, loanApplicationId] : [userId];
    const existingStatement = await db.select(TABLES.BANK_STATEMENTS, '*', whereClause, params);

    const existingFileRef = existingStatement?.statement_url || existingStatement?.cloudinary_public_id;
    if (
      existingFileRef &&
      !(await isStorageObjectShared(existingFileRef, {
        table: TABLES.BANK_STATEMENTS,
        excludeId: existingStatement.id,
      }))
    ) {
      await s3Service.deleteObject(existingFileRef).catch(console.error);
    }

    const statementUrl = file.path;
    const publicId = file.filename;

    const data = {
      user_id: userId,
      loan_application_id: loanApplicationId || null,
      fetch_type: 'upload',
      bank_name: bankName || null,
      account_number_masked: accountNumber ? maskAccountNumber(accountNumber) : null,
      ifsc_code: ifscCode?.toUpperCase() || null,
      statement_url: statementUrl,
      cloudinary_public_id: publicId,
      file_format: file.mimetype || 'application/pdf',
      statement_password: statementPassword || null,
      statement_from_date: fromDate || null,
      statement_to_date: toDate || null,
      analysis_status: ANALYSIS_STATUS.PENDING
    };

    let statementId = existingStatement ? existingStatement.id : undefined;
    if (existingStatement) {
      await db.update(TABLES.BANK_STATEMENTS, data, 'id = ?', [existingStatement.id]);
    } else {
      const insertResult = await db.insert(TABLES.BANK_STATEMENTS, data);
      statementId = insertResult.insertId;
    }

    rabbitmqService.publishBankAnalysisTask({
      statementId,
      userId,
      loanApplicationId: loanApplicationId || null
    });

    await updateApplicationStep(userId, 'bank_statement', STEP_STATUS.COMPLETED, loanApplicationId || null);

    let progress = null;
    try {
      const { getProgressForUser } = require('../../loan/services/application/loanService');
      progress = await getProgressForUser(userId, loanApplicationId || null);
    } catch (err) {
      console.error('[DocumentService] Progress fetch failed:', err.message);
    }

    return {
      status: 'uploaded',
      analysisStatus: ANALYSIS_STATUS.PENDING,
      nextStep: 'loan_offer',
      progress,
      // So Review can mark docs complete without waiting for a dashboard refetch
      bankStatement: {
        id: statementId,
        loan_application_id: loanApplicationId || null,
        statement_url: statementUrl,
        file_format: file.mimetype || 'application/pdf',
        analysis_status: ANALYSIS_STATUS.PENDING,
        status: 'uploaded',
        file_name: publicId,
        uploaded_at: getDbTimestamp(),
      },
    };
  }

  /**
   * Upload Salary Slip for Customer
   */
  async uploadSalarySlip(userId, file, slipData) {
    if (!file) {
      throw new Error('Salary slip file is required');
    }

    const { loanApplicationId, monthTag } = slipData;
    const fileUrl = file.path;
    const publicId = file.filename;
    const fileFormat = file.mimetype || null;

    // Check for existing slip for the same month and application
    const existingSlip = await db.select('tbl_salary_slips', '*', 'loan_application_id = ? AND month_tag = ?', [loanApplicationId || null, monthTag || null]);

    if (existingSlip) {
      const oldFileRef = existingSlip.file_url || existingSlip.cloudinary_public_id;
      if (
        oldFileRef &&
        !(await isStorageObjectShared(oldFileRef, {
          table: TABLES.SALARY_SLIPS,
          excludeId: existingSlip.id,
        }))
      ) {
        await s3Service.deleteObject(oldFileRef).catch(console.error);
      }

      await db.update('tbl_salary_slips', {
        file_url: fileUrl,
        cloudinary_public_id: publicId,
        file_format: fileFormat,
        uploaded_at: getDbTimestamp(),
        verification_status: 'pending'
      }, 'id = ?', [existingSlip.id]);

      return {
        id: existingSlip.id,
        updated: true,
        salarySlip: {
          id: existingSlip.id,
          loan_application_id: loanApplicationId || null,
          file_url: fileUrl,
          file_format: fileFormat,
          month_tag: monthTag || 'latest',
          verification_status: 'pending',
        },
      };
    }

    const result = await db.insert('tbl_salary_slips', {
      user_id: userId,
      loan_application_id: loanApplicationId || null,
      file_url: fileUrl,
      cloudinary_public_id: publicId,
      file_format: fileFormat,
      month_tag: monthTag || 'latest',
    });

    return {
      id: result.insertId,
      updated: false,
      salarySlip: {
        id: result.insertId,
        loan_application_id: loanApplicationId || null,
        file_url: fileUrl,
        file_format: fileFormat,
        month_tag: monthTag || 'latest',
        verification_status: 'pending',
      },
    };
  }

  /**
   * Get Salary Slips for Customer
   */
  async getSalarySlips(userId, loanApplicationId) {
    return await db.selectAll(
      'tbl_salary_slips',
      'id, month_tag, file_url, verification_status, uploaded_at, created_at',
      'user_id = ? AND loan_application_id = ?',
      [userId, loanApplicationId || null],
      'ORDER BY created_at DESC'
    );
  }

  /**
   * Get Bank Statement Status
   */
  async getBankStatementStatus(userId, loanApplicationId = null) {
    const whereClause = loanApplicationId ? 'user_id = ? AND loan_application_id = ?' : 'user_id = ? AND loan_application_id IS NULL';
    const params = loanApplicationId ? [userId, loanApplicationId] : [userId];

    const statement = await db.select(
      TABLES.BANK_STATEMENTS,
      'id, loan_application_id, fetch_type, bank_name, account_number_masked, analysis_status, avg_monthly_balance, salary_credits_count, bounce_count, created_at',
      whereClause,
      params
    );

    if (!statement) {
      return { status: 'not_uploaded' };
    }

    return {
      status: statement.analysis_status,
      fetchType: statement.fetch_type,
      bankName: statement.bank_name,
      accountMasked: statement.account_number_masked,
      analysis: statement.analysis_status === ANALYSIS_STATUS.COMPLETED ? {
        avgBalance: statement.avg_monthly_balance,
        salaryCredits: statement.salary_credits_count,
        bounceCount: statement.bounce_count
      } : null,
      uploadedAt: statement.created_at
    };
  }

  /**
   * Upload Residence Proof
   */
  async uploadResidenceProof(userId, files, proofData) {
    if (!files || !Array.isArray(files) || files.length === 0) {
      throw new Error('Document files are required');
    }

    const { loanApplicationId, documentTypes } = proofData;
    let parsedDocTypes = [];
    try {
      if (documentTypes) {
        parsedDocTypes = typeof documentTypes === 'string' ? JSON.parse(documentTypes) : documentTypes;
      }
    } catch (e) {
      console.error('Error parsing document types:', e);
    }

    const existingProofs = await db.selectAll(
      TABLES.RESIDENCE_PROOFS,
      '*',
      'user_id = ? AND verification_status != ?',
      [userId, VERIFICATION_STATUS.REJECTED]
    );

    if (files.length < 2 && (!existingProofs || existingProofs.length === 0)) {
      throw new Error('Please upload at least 2 documents');
    }

    const existingKeys = new Set(
      (existingProofs || []).flatMap((proof) => [proof.document_url, proof.cloudinary_public_id].filter(Boolean))
    );

    const uploadedProofs = [];
    const defaultDocTypes = ['electricity_bill', 'gas_bill', 'water_bill', 'rent_agreement', 'property_tax', 'aadhaar_card', 'voter_id', 'driving_license'];

    const { hashString, findContentHashCollision } = require('../../../utils/fraud/documentIntegrity');

    const insertJobs = files.map((file, i) => {
      const documentType = parsedDocTypes[i] || defaultDocTypes[i % defaultDocTypes.length];
      const documentUrl = file.path || null;
      const publicId = file.filename || null;
      const fileFormat = file.mimetype || null;
      const contentHash =
        file.contentHash ||
        (documentUrl ? hashString(`${documentUrl}|${publicId || ''}`) : null);
      if ((documentUrl && existingKeys.has(documentUrl)) || (publicId && existingKeys.has(publicId))) {
        return null;
      }
      return { i, documentType, documentUrl, publicId, fileFormat, contentHash };
    }).filter(Boolean);

    const inserted = await Promise.all(insertJobs.map(async (job) => {
      let collision = null;
      if (job.contentHash) {
        collision = await findContentHashCollision(userId, job.contentHash);
        if (collision) {
          try {
            const fraudDetectionService = require('../../../services/fraud/fraudDetectionService');
            await fraudDetectionService.evaluate({
              userId,
              loanApplicationId: loanApplicationId || null,
              stage: 'document',
              context: { documentHashCollision: true },
            });
          } catch (fraudErr) {
            console.warn('[DocumentService] fraud evaluate on hash collision:', fraudErr.message);
          }
        }
      }

      const row = {
        user_id: userId || null,
        loan_application_id: loanApplicationId || null,
        document_type: job.documentType || 'other',
        document_url: job.documentUrl,
        cloudinary_public_id: job.publicId,
        file_format: job.fileFormat,
        content_hash: job.contentHash || null,
        verification_status: VERIFICATION_STATUS.PENDING,
      };

      let result;
      try {
        result = await db.insert(TABLES.RESIDENCE_PROOFS, row);
      } catch (insErr) {
        if (String(insErr.message || '').includes('content_hash')) {
          delete row.content_hash;
          result = await db.insert(TABLES.RESIDENCE_PROOFS, row);
        } else {
          throw insErr;
        }
      }

      setTimeout(async () => {
        try {
          const ocrResult = simulateOCRProcessing();
          await db.update(TABLES.RESIDENCE_PROOFS, {
            ocr_status: ocrResult.status,
            verification_status: ocrResult.verificationStatus,
            rejection_reason: ocrResult.rejectionReason
          }, 'id = ?', [result.insertId]);
        } catch (err) {
          console.error('OCR error:', err);
        }
      }, 2000 + (job.i * 1000));

      return {
        id: result.insertId,
        document_type: job.documentType,
        status: VERIFICATION_STATUS.PENDING,
        contentHashCollision: Boolean(collision),
      };
    }));

    uploadedProofs.push(...inserted);

    const totalProofs = existingProofs.length + uploadedProofs.length;

    return {
      uploadedDocuments: uploadedProofs,
      totalUploaded: totalProofs,
      required: MIN_RESIDENCE_PROOFS,
      stepCompleted: totalProofs >= MIN_RESIDENCE_PROOFS
    };
  }

  /**
   * Get Residence Proofs
   */
  async getResidenceProofs(userId) {
    const proofs = await db.selectAll(
      TABLES.RESIDENCE_PROOFS,
      'id, document_type, document_url, file_format, ocr_status, verification_status, rejection_reason, created_at',
      'user_id = ?',
      [userId],
      'ORDER BY created_at DESC'
    );

    const validProofs = proofs.filter(p => p.verification_status !== VERIFICATION_STATUS.REJECTED);

    return {
      proofs,
      validCount: validProofs.length,
      required: MIN_RESIDENCE_PROOFS,
      isComplete: validProofs.length >= MIN_RESIDENCE_PROOFS
    };
  }

  /**
   * Delete Residence Proof
   */
  async deleteResidenceProof(userId, proofId) {
    const proof = await db.select(TABLES.RESIDENCE_PROOFS, '*', 'id = ? AND user_id = ?', [proofId, userId]);

    if (!proof) {
      throw new Error('Residence proof not found');
    }

    if (proof.loan_application_id) {
      const owner = await db.select(
        TABLES.LOAN_APPLICATIONS,
        'application_status',
        'id = ?',
        [proof.loan_application_id]
      );
      if (owner && String(owner.application_status || '').toLowerCase() !== 'draft') {
        const err = new Error('This document belongs to a submitted application and cannot be deleted');
        err.statusCode = 403;
        throw err;
      }
    }

    const fileRef = proof.document_url || proof.cloudinary_public_id;
    if (
      fileRef &&
      !(await isStorageObjectShared(fileRef, {
        table: TABLES.RESIDENCE_PROOFS,
        excludeId: proof.id,
      }))
    ) {
      await s3Service.deleteObject(fileRef).catch(console.error);
    }

    await db.delete(TABLES.RESIDENCE_PROOFS, 'id = ?', [proofId]);
    return { success: true };
  }

  /**
   * Mobile numbers the applicant must not reuse as references (login, eligibility, etc.).
   */
  async getApplicantForbiddenMobiles(userId) {
    const forbidden = new Set();
    const add = (mobile) => {
      const normalized = normalizeIndianMobile(mobile);
      if (normalized.length === 10) {
        forbidden.add(normalized);
      }
    };

    const [user, profile] = await Promise.all([
      db.select(TABLES.USERS, 'mobile', 'id = ?', [userId]),
      db.select(TABLES.USER_PROFILES, 'mobile, alternate_mobile', 'user_id = ?', [userId]),
    ]);

    add(user?.mobile);
    add(profile?.mobile);
    add(profile?.alternate_mobile);

    return forbidden;
  }

  async assertReferenceNotRegisteredCustomer(mobile, userId, refLabel) {
    const normalized = normalizeIndianMobile(mobile);
    if (!isValidIndianMobile(normalized)) {
      const label = refLabel ? `Reference ${refLabel}` : 'Contact';
      throw new Error(`${label}: Enter a valid 10-digit mobile number starting with 6-9`);
    }

    const [ownerUser, ownerProfile] = await Promise.all([
      db.select(TABLES.USERS, 'id', 'mobile = ? AND id != ?', [normalized, userId]),
      db.select(TABLES.USER_PROFILES, 'user_id', 'mobile = ? AND user_id != ?', [normalized, userId]),
    ]);

    if (ownerUser || ownerProfile) {
      throw new Error(
        `Reference ${refLabel} (${normalized}) is already registered as an Immediate Salary customer. Please provide a different contact.`
      );
    }
  }

  assertReferenceMobileRules({ ref1Mobile, ref2Mobile, forbiddenMobiles }) {
    const n1 = normalizeIndianMobile(ref1Mobile);
    const n2 = normalizeIndianMobile(ref2Mobile);

    if (!isValidIndianMobile(n1)) {
      throw new Error('Reference 1: Enter a valid 10-digit mobile number starting with 6-9');
    }
    if (!isValidIndianMobile(n2)) {
      throw new Error('Reference 2: Enter a valid 10-digit mobile number starting with 6-9');
    }

    if (forbiddenMobiles.has(n1)) {
      throw new Error(
        'Reference 1 cannot use your own mobile number or a number already used in your application (e.g. eligibility step).'
      );
    }
    if (forbiddenMobiles.has(n2)) {
      throw new Error(
        'Reference 2 cannot use your own mobile number or a number already used in your application (e.g. eligibility step).'
      );
    }

    if (n1 === n2) {
      throw new Error('Reference mobile numbers must be different from each other');
    }

    return { ref1Mobile: n1, ref2Mobile: n2 };
  }

  /**
   * Add Reference
   */
  async addReference(userId, referenceData) {
    const relationshipToType = {
      'Brother': 'family',
      'Sister': 'family',
      'Father': 'family',
      'Mother': 'family',
      'parent': 'family',
      'spouse': 'family',
      'sibling': 'family',
      'relative': 'family',
      'Friend': 'friend',
      'Colleague': 'colleague',
      'family': 'family',
      'friend': 'friend',
      'colleague': 'colleague',
      'other': 'other'
    };

    // Handle Dual Reference Payload (from new ReferenceForm)
    if (referenceData.ref1_mobile && referenceData.ref2_mobile) {
      const {
        ref1_name, ref1_mobile, ref1_relationship,
        ref2_name, ref2_mobile, ref2_relationship,
        loan_application_id
      } = referenceData;

      const forbiddenMobiles = await this.getApplicantForbiddenMobiles(userId);
      const normalized = this.assertReferenceMobileRules({
        ref1Mobile: ref1_mobile,
        ref2Mobile: ref2_mobile,
        forbiddenMobiles,
      });

      await Promise.all([
        this.assertReferenceNotRegisteredCustomer(normalized.ref1Mobile, userId, 1),
        this.assertReferenceNotRegisteredCustomer(normalized.ref2Mobile, userId, 2),
      ]);

      // Replace only this lead's references; previous leads keep theirs (and their verification history)
      if (loan_application_id) {
        await db.delete(
          TABLES.REFERENCE_DETAILS,
          'user_id = ? AND (loan_application_id = ? OR loan_application_id IS NULL)',
          [userId, loan_application_id]
        );
      } else {
        await db.delete(TABLES.REFERENCE_DETAILS, 'user_id = ? AND loan_application_id IS NULL', [userId]);
      }

      // Insert Reference 1
      await db.insert(TABLES.REFERENCE_DETAILS, {
        user_id: userId,
        loan_application_id: loan_application_id || null,
        reference_type: relationshipToType[ref1_relationship] || 'other',
        reference_name: ref1_name,
        reference_mobile: normalized.ref1Mobile,
        relationship: ref1_relationship,
        verification_status: VERIFICATION_STATUS.PENDING
      });

      // Insert Reference 2
      await db.insert(TABLES.REFERENCE_DETAILS, {
        user_id: userId,
        loan_application_id: loan_application_id || null,
        reference_type: relationshipToType[ref2_relationship] || 'other',
        reference_name: ref2_name,
        reference_mobile: normalized.ref2Mobile,
        relationship: ref2_relationship,
        verification_status: VERIFICATION_STATUS.PENDING
      });

      if (loan_application_id) {
        try {
          await autoVerifyMatchingReferences(userId, loan_application_id);
          await recomputeCustomerReferenceStatus(userId, loan_application_id);
        } catch (err) {
          console.error('[DocumentService] Reference auto-verify failed:', err.message);
        }
      }

      await updateApplicationStep(userId, 'reference', STEP_STATUS.COMPLETED, loan_application_id);

      let progress = null;
      try {
        const { getProgressForUser } = require('../../loan/services/application/loanService');
        progress = await getProgressForUser(userId, loan_application_id || null);
      } catch (err) {
        console.error('[DocumentService] Progress fetch failed:', err.message);
      }

      return {
        nextStep: 'disbursal_bank',
        progress
      };
    }

    // Single Reference Logic (Legacy)
    const { relationship, name, mobile, email, address, loanApplicationId } = referenceData;

    const forbiddenMobiles = await this.getApplicantForbiddenMobiles(userId);
    const normalizedMobile = normalizeIndianMobile(mobile);

    if (!isValidIndianMobile(normalizedMobile)) {
      throw new Error('Please enter a valid 10-digit mobile number starting with 6-9');
    }

    if (forbiddenMobiles.has(normalizedMobile)) {
      throw new Error('Cannot use your own mobile or a number already used in your application as a reference');
    }

    await this.assertReferenceNotRegisteredCustomer(normalizedMobile, userId, '');

    const existing = await db.select(
      TABLES.REFERENCE_DETAILS,
      '*',
      'user_id = ? AND reference_mobile = ?',
      [userId, normalizedMobile]
    );
    if (existing) {
      throw new Error('This reference already added');
    }

    const referenceType = relationshipToType[relationship] || 'other';

    const result = await db.insert(TABLES.REFERENCE_DETAILS, {
      user_id: userId,
      loan_application_id: loanApplicationId || null,
      reference_type: referenceType,
      reference_name: name,
      reference_mobile: normalizedMobile,
      reference_email: email || null,
      relationship: relationship || null,
      verification_status: VERIFICATION_STATUS.PENDING
    });

    await updateApplicationStep(userId, 'reference', STEP_STATUS.COMPLETED, loanApplicationId);

    return {
      id: result.insertId,
      nextStep: 'disbursal_bank'
    };
  }

  /**
   * Get References
   */
  async getReferences(userId) {
    const references = await db.selectAll(
      TABLES.REFERENCE_DETAILS,
      'id, reference_type, reference_name, reference_mobile, relationship, verification_status, created_at',
      'user_id = ?',
      [userId],
      'ORDER BY created_at DESC'
    );

    return { references };
  }

  /**
   * Delete Reference
   */
  async deleteReference(userId, referenceId) {
    const reference = await db.select(TABLES.REFERENCE_DETAILS, '*', 'id = ? AND user_id = ?', [referenceId, userId]);
    if (!reference) {
      throw new Error('Reference not found');
    }

    await db.delete(TABLES.REFERENCE_DETAILS, 'id = ?', [referenceId]);
    return { success: true };
  }

  /**
   * Add Disbursal Bank Details
   */
  async addDisbursalBankDetails(userId, bankData) {
    const { accountHolderName, accountNumber, accountType, upiId } = bankData;
    const ifscCode = String(bankData.ifscCode || '').replace(/\s+/g, '').toUpperCase();

    // Validate IFSC
    const ifscResult = await validateIFSC(ifscCode);
    let bankName = null, branchName = null;

    if (ifscResult.success) {
      bankName = ifscResult.data.bank;
      branchName = ifscResult.data.branch;
    }

    const existing = await db.select(TABLES.DISBURSAL_BANK_DETAILS, '*', 'user_id = ?', [userId]);

    const data = {
      user_id: userId,
      account_holder_name: accountHolderName,
      account_number: accountNumber,
      account_number_masked: maskAccountNumber(accountNumber),
      ifsc_code: ifscCode,
      bank_name: bankName,
      branch_name: branchName,
      account_type: accountType || 'savings',
      upi_id: upiId || null,
      is_verified: 0,
      penny_drop_status: PENNY_DROP_STATUS.PENDING,
      is_primary: 1
    };

    let bankDetailId;
    if (existing) {
      await db.update(TABLES.DISBURSAL_BANK_DETAILS, data, 'id = ?', [existing.id]);
      bankDetailId = existing.id;
    } else {
      const result = await db.insert(TABLES.DISBURSAL_BANK_DETAILS, data);
      bankDetailId = result.insertId;
    }

    // Penny drop verification should only happen manually by Admin or via actual Webhook.
    // The legacy simulated step 2000ms after submission is removed to prevent instant failure overwrites.

    await updateApplicationStep(userId, 'disbursal_bank', STEP_STATUS.COMPLETED);

    let progress = null;
    try {
      const { getProgressForUser } = require('../../loan/services/application/loanService');
      progress = await getProgressForUser(userId, bankData?.loan_application_id || bankData?.applicationId || null);
    } catch (err) {
      console.error('[DocumentService] Progress fetch failed:', err.message);
    }

    return {
      id: bankDetailId,
      bankName,
      branchName,
      accountMasked: maskAccountNumber(accountNumber),
      nextStep: 'bank_statement',
      progress
    };
  }

  /**
   * Get Disbursal Bank Details
   */
  async getDisbursalBankDetails(userId) {
    const bankDetails = await db.select(
      TABLES.DISBURSAL_BANK_DETAILS,
      'id, account_holder_name, account_number_masked, account_number, ifsc_code, bank_name, branch_name, account_type, upi_id, is_verified, penny_drop_status, wf_status, wf_reason_code, wf_customer_message, wf_retry_count, wf_max_retry, wf_editable_fields',
      'user_id = ?',
      [userId]
    );

    if (!bankDetails) {
      return { status: 'not_added', wf_status: 'NOT_STARTED' };
    }

    return {
      ...bankDetails,
      isVerified: bankDetails.is_verified === 1,
      wf_editable_fields: bankDetails.wf_editable_fields ? JSON.parse(bankDetails.wf_editable_fields) : null
    };
  }

  /**
   * Get Document Vault for User
   * Returns all downloadable documents (Sanction, Agreement, NOC)
   */
  async getDocumentVault(userId) {
    const loans = await db.query(`
      SELECT la.id, la.lead_id, la.loan_account_number, la.application_status, la.noc_url, la.created_at, la.closed_at,
             la.esign_status, la.esign_completed_at,
             ed.signed_document_url as combined_agreement_url
      FROM tbl_loan_applications la
      LEFT JOIN tbl_esign_documents ed ON la.id = ed.loan_application_id 
           AND (ed.esign_status = 'signed' OR ed.esign_status = 'completed')
           AND ed.document_type = 'combined_agreement'
      WHERE la.user_id = ?
      ORDER BY la.created_at DESC
    `, [userId]);

    const vault = [];

    for (const loan of loans) {
      const documents = [];

      // Only show the Signed Sanction Letter / Combined Agreement
      // As per user request: "user can see thier doucmnt only one ... sacntion letter singed ok that pdf only"
      if (loan.combined_agreement_url) {
        documents.push({
          name: 'Signed Sanction Letter',
          type: 'esign_signed',
          url: loan.combined_agreement_url,
          date: loan.esign_completed_at || loan.created_at
        });
      }

      if (documents.length > 0) {
        vault.push({
          applicationId: loan.id,
          applicationNumber: publicLoanRef(loan),
          leadId: loan.lead_id || null,
          loanAccountNumber: loan.loan_account_number || null,
          status: loan.application_status,
          documents
        });
      }
    }

    return vault;
  }
}

module.exports = new DocumentService();
module.exports.TABLES = TABLES;
module.exports.ANALYSIS_STATUS = ANALYSIS_STATUS;
module.exports.VERIFICATION_STATUS = VERIFICATION_STATUS;