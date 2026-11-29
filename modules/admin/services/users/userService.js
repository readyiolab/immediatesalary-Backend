const { db, TABLES, maskMobile, maskEmail, maskPAN, formatPagination, logAdminActivity, queryLib } = require('../shared/shared');
const { enrichSelfieRecord, enrichKycRecord } = require('../../../../utils/loan/mediaDisplay');
const { generateOTP, isValidEmail } = require('../../../../utils/common/helpers');
const { sendOfficeEmailOTP: sendOfficeEmailOtpMail } = require('../../../../services/notification/notificationService');
const { emailOtpExpiryMinutes, otpExpiryMinutes } = require('../../../../config/dotenvConfig');
const { normalizeEmail } = require('../../../../utils/identity/emailOwnership');
const moment = require('moment');

class ExporterClass {
  // =========================
  async getAllUsers(filters) {
    const { page = 1, limit = 20, status, search, sortBy = 'created_at', sortOrder = 'DESC' } = filters;

    const baseQuery = `
      SELECT 
        u.id, u.uuid, u.mobile, u.email, u.status, u.created_at, u.last_login,
        up.full_name, up.mobile AS profile_mobile, up.personal_email
      FROM ${TABLES.USERS} u
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
    `;

    const filterConfigs = [
      { field: 'u.role', operator: '=', value: 'user' }
    ];

    if (status) {
      filterConfigs.push({ field: 'u.status', operator: '=', value: status });
    }

    if (search && String(search).trim()) {
      const q = `%${String(search).trim()}%`;
      filterConfigs.push({
        customWhere: `(
          u.mobile LIKE ? OR u.email LIKE ? OR u.uuid LIKE ?
          OR LOWER(up.full_name) LIKE LOWER(?) OR up.mobile LIKE ? OR up.personal_email LIKE ? OR up.pancard LIKE ?
        )`,
        params: [q, q, q, q, q, q, q]
      });
    }

    const { data: users, pagination } = await queryLib.executePaginatedQuery({
      baseQuery,
      filters: filters,
      filterConfigs,
      page,
      limit,
      sortBy,
      sortOrder,
      allowedSortFields: ['id', 'created_at', 'status', 'last_login', 'full_name'],
      tableAliases: {
        'id': 'u.id',
        'created_at': 'u.created_at',
        'status': 'u.status',
        'last_login': 'u.last_login',
        'full_name': 'up.full_name'
      }
    });

    return {
      users: users.map((user) => ({
        id: user.id,
        uuid: user.uuid,
        status: user.status,
        created_at: user.created_at,
        last_login: user.last_login,
        fullName: user.full_name,
        full_name: user.full_name,
        mobile: user.mobile || user.profile_mobile,
        email: user.email || user.personal_email
      })),
      pagination
    };
  }

  async getUserDetails(userId) {
    const user = await db.select(TABLES.USERS, 'id, uuid, mobile, email, status, two_factor_enabled, last_login, created_at', 'id = ?', [userId]);
    if (!user) {
      throw new Error('User not found');
    }

    // Fetch all related data in parallel with specific columns
    const results = await Promise.allSettled([
      db.select(TABLES.USER_PROFILES, 'id, user_id, full_name, pancard, pancard_verified, dob, gender, personal_email, personal_email_verified, mobile, alternate_mobile, employment_type, company_name, company_type, salary_mode, next_salary_date, net_monthly_income, pincode, city, state, current_address, address, profile_completion_percent, eligibility_status, max_loan_amount, office_email, residence_since_months', 'user_id = ?', [userId]),
      db.select(TABLES.EKYC_VERIFICATIONS, 'id, verification_status, aadhaar_name, aadhaar_number_masked, aadhaar_photo_url, aadhaar_dob, aadhaar_gender, aadhaar_address, verified_at, digio_request_id', 'user_id = ?', [userId]),
      db.select(TABLES.SELFIE_UPLOADS, 'id, selfie_url, verification_status, face_match_score, face_match_status, liveness_check, uploaded_at', 'user_id = ?', [userId]),
      db.select(TABLES.BANK_STATEMENTS, 'id, bank_name, account_number, analysis_status, uploaded_at', 'user_id = ?', [userId]),
      db.select(TABLES.DISBURSAL_BANK_DETAILS, 'id, bank_name, branch_name, account_holder_name, account_number_masked, ifsc_code, account_type, is_verified, penny_drop_status', 'user_id = ?', [userId]),
      db.selectAll(TABLES.REFERENCE_DETAILS, 'id, reference_name, reference_mobile, reference_relationship', 'user_id = ?', [userId]),
      db.selectAll(TABLES.RESIDENCE_PROOFS, 'id, document_type, document_url, file_format, address_line1, city, state, pincode, verification_status', 'user_id = ? AND source_document_id IS NULL', [userId]),
      db.selectAll(TABLES.LOAN_APPLICATIONS, 'id, lead_id, loan_account_number, principal_amount, approved_amount, tenure_days, application_status, created_at, submitted_at', 'user_id = ?', [userId], 'ORDER BY created_at DESC'),
      db.selectAll(TABLES.APPLICATION_STEPS, 'step_name, step_status, completed_at', 'user_id = ?', [userId], 'ORDER BY step_order ASC')
    ]);

    const [profile, kyc, selfie, bankStatement, bankDetails, references, residenceProofs, applications, applicationSteps] = 
      results.map(r => r.status === 'fulfilled' ? r.value : (r.reason instanceof Array ? [] : null));

    return {
      user: {
        id: user.id,
        uuid: user.uuid,
        mobile: user.mobile,
        email: user.email,
        status: user.status,
        twoFactorEnabled: user.two_factor_enabled === 1,
        lastLogin: user.last_login,
        createdAt: user.created_at
      },
      profile,
      kyc: enrichKycRecord(kyc),
      selfie: enrichSelfieRecord(selfie),
      bankStatement,
      bankDetails,
      references,
      residenceProofs,
      applications,
      applicationSteps: applicationSteps || [],
      reapplicationData: await (async () => { try { return await require('../../../../modules/loan/services/application/loanService').getReapplicationData(userId); } catch (e) { console.error('[AdminUserService] Failed to fetch reapplication data:', e.message); return null; } })()
    };
  }

  async updateUserStatus(userId, status, reason, adminId, ipAddress = null) {
    const user = await db.select(TABLES.USERS, 'id, status', 'id = ?', [userId]);
    if (!user) {
      throw new Error('User not found');
    }

    await db.update(TABLES.USERS, { status }, 'id = ?', [userId]);

    await logAdminActivity(
      adminId,
      'UPDATE_USER_STATUS',
      'tbl_users',
      userId,
      userId,
      { status: user.status },
      { status, reason },
      ipAddress
    );

    return { status };
  }

  // Get users who are in the application process
  async getUsersInProgress(filters = {}) {
    const { page = 1, limit = 20 } = filters;
    const offset = (page - 1) * limit;

    // Get users who have completed at least one step but may not have loan applications yet
    const usersWithSteps = await db.queryAll(`
      SELECT DISTINCT u.id, u.uuid, u.mobile, u.email, u.status, u.created_at,
             up.full_name, up.eligibility_status, up.profile_completion_percent,
             COUNT(steps.id) as completed_steps
      FROM ${TABLES.USERS} u
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
      LEFT JOIN ${TABLES.APPLICATION_STEPS} steps ON u.id = steps.user_id AND steps.step_status = 'completed'
      WHERE u.role = 'user' AND (up.eligibility_status IS NOT NULL OR steps.id IS NOT NULL)
      GROUP BY u.id
      ORDER BY u.created_at DESC
      LIMIT ? OFFSET ?
    `, [Number(limit), Number(offset)]);

    if (!usersWithSteps || usersWithSteps.length === 0) {
      return { users: [], pagination: formatPagination(page, limit, 0) };
    }

    const userIds = usersWithSteps.map(u => u.id);

    // ✅ OPTIMIZATION: Bulk fetch latest applications and all steps
    const userIdPlaceholders = userIds.map(() => '?').join(',');
    const [allApplications, allSteps] = await Promise.all([
      db.queryAll(`
        SELECT la.id, la.lead_id, la.loan_account_number, la.application_status, la.created_at, la.user_id
        FROM ${TABLES.LOAN_APPLICATIONS} la
        INNER JOIN (
          SELECT user_id, MAX(created_at) as max_created_at
          FROM ${TABLES.LOAN_APPLICATIONS}
          WHERE user_id IN (${userIdPlaceholders})
          GROUP BY user_id
        ) latest ON la.user_id = latest.user_id AND la.created_at = latest.max_created_at
      `, [...userIds]),
      db.queryAll(`
        SELECT step_name, step_status, completed_at, user_id
        FROM ${TABLES.APPLICATION_STEPS}
        WHERE user_id IN (${userIdPlaceholders})
        ORDER BY step_order ASC
      `, [...userIds])
    ]);

    // Grouping by user_id for fast lookup
    const appsByUser = {};
    allApplications.forEach(app => appsByUser[app.user_id] = app);
    
    const stepsByUser = {};
    allSteps.forEach(step => {
      if (!stepsByUser[step.user_id]) stepsByUser[step.user_id] = [];
      stepsByUser[step.user_id].push(step);
    });

    const enrichedUsers = usersWithSteps.map(user => ({
      ...user,
      mobile: maskMobile(user.mobile),
      email: user.email ? maskEmail(user.email) : null,
      latestApplication: appsByUser[user.id] || null,
      applicationSteps: stepsByUser[user.id] || []
    }));

    // Get total count
    const totalResult = await db.queryAll(`
      SELECT COUNT(DISTINCT u.id) as total
      FROM ${TABLES.USERS} u
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
      LEFT JOIN ${TABLES.APPLICATION_STEPS} steps ON u.id = steps.user_id
      WHERE u.role = 'user' AND (up.eligibility_status IS NOT NULL OR steps.id IS NOT NULL)
    `);

    const total = totalResult[0]?.total || 0;

    return {
      users: enrichedUsers,
      pagination: formatPagination(page, limit, total)
    };
  }

  // Get users with comprehensive details for admin
  async getAllUsersWithDetails(filters) {
    const { page = 1, limit = 20, search, status, sortBy = 'created_at', sortOrder = 'DESC' } = filters;

    let where = '1=1';
    const params = [];

    const normalizedSearch = String(search || '').trim();
    if (normalizedSearch) {
      where += ' AND (u.mobile LIKE ? OR LOWER(up.full_name) LIKE LOWER(?) OR up.pancard LIKE ?)';
      const pattern = `%${normalizedSearch}%`;
      params.push(pattern, pattern, pattern);
    }

    if (status) {
      where += ' AND up.eligibility_status = ?';
      params.push(status);
    }

    const ALLOWED_SORT_FIELDS = ['id', 'created_at', 'status', 'last_login'];
    const safeSortBy = ALLOWED_SORT_FIELDS.includes(sortBy) ? sortBy : 'created_at';
    const safeSortOrder = ['ASC', 'DESC'].includes(sortOrder.toUpperCase()) ? sortOrder.toUpperCase() : 'DESC';

    const offset = (page - 1) * limit;
    const users = await db.queryAll(`
      SELECT 
        u.id, u.mobile, u.email, u.created_at,
        up.full_name, up.pancard, up.eligibility_status, up.profile_completion_percent,
        
        -- Residence Proof Status
        CASE WHEN rp.user_id IS NOT NULL THEN 'Uploaded' ELSE 'Pending' END as residence_proof_status,
        
        -- Reference Status
        CASE WHEN rd.user_id IS NOT NULL THEN 'Provided' ELSE 'Pending' END as reference_status,
        
        -- Bank Status
        CASE WHEN bd.user_id IS NOT NULL THEN 'Added' ELSE 'Pending' END as bank_details_status,
        
        -- Bank Statement Status
        CASE WHEN bs.user_id IS NOT NULL THEN 'Uploaded' ELSE 'Pending' END as bank_statement_status,
        
        -- Application Status
        CASE WHEN la.user_id IS NOT NULL THEN la.application_status ELSE 'Not Applied' END as loan_application_status,
        la.lead_id, la.loan_account_number, la.principal_amount,
        
        -- Overall Progress
        CASE 
          WHEN up.eligibility_status = 'not_eligible' THEN 'Not Eligible'
          WHEN up.eligibility_status = 'eligible' AND rp.user_id IS NOT NULL AND rd.user_id IS NOT NULL 
               AND bd.user_id IS NOT NULL AND bs.user_id IS NOT NULL THEN 'Ready'
          WHEN up.eligibility_status = 'eligible' THEN 'In Progress'
          ELSE 'Just Started'
        END as overall_status

      FROM ${TABLES.USERS} u
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
      LEFT JOIN ${TABLES.RESIDENCE_PROOFS} rp ON u.id = rp.user_id
      LEFT JOIN ${TABLES.REFERENCE_DETAILS} rd ON u.id = rd.user_id
      LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} bd ON u.id = bd.user_id
      LEFT JOIN ${TABLES.BANK_STATEMENTS} bs ON u.id = bs.user_id
      LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON u.id = la.user_id
      WHERE ${where}
      ORDER BY u.${safeSortBy} ${safeSortOrder}
      LIMIT ? OFFSET ?
    `, [...params, Number(limit), Number(offset)]);

    const totalResult = await db.query(`
      SELECT COUNT(DISTINCT u.id) as total
      FROM ${TABLES.USERS} u
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
      LEFT JOIN ${TABLES.RESIDENCE_PROOFS} rp ON u.id = rp.user_id
      LEFT JOIN ${TABLES.REFERENCE_DETAILS} rd ON u.id = rd.user_id
      LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} bd ON u.id = bd.user_id
      LEFT JOIN ${TABLES.BANK_STATEMENTS} bs ON u.id = bs.user_id
      LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON u.id = la.user_id
      WHERE ${where}
    `, params);

    return {
      users: users.map(user => ({
        ...user,
        mobile: maskMobile(user.mobile),
        pancard: user.pancard ? maskPAN(user.pancard) : null,
        account_number: user.account_number ? user.account_number.slice(-4).padStart(user.account_number.length, 'X') : null
      })),
      pagination: formatPagination(page, limit, totalResult?.total || 0)
    };
  }

  // Get users who have completed prerequisites and are ready to apply
  async getUsersReadyToApply(filters) {
    const { page = 1, limit = 20, search, sortBy = 'created_at', sortOrder = 'DESC' } = filters;

    let where = `
      up.profile_completion_percent >= 50 
      AND (up.eligibility_status = 'eligible' OR up.eligibility_status IS NULL)
    `;
    const params = [];

    const normalizedSearch = String(search || '').trim();
    if (normalizedSearch) {
      where += ' AND (u.mobile LIKE ? OR LOWER(up.full_name) LIKE LOWER(?))';
      const pattern = `%${normalizedSearch}%`;
      params.push(pattern, pattern);
    }

    const ALLOWED_SORT_FIELDS = ['id', 'created_at', 'status', 'last_login'];
    const safeSortBy = ALLOWED_SORT_FIELDS.includes(sortBy) ? sortBy : 'created_at';
    const safeSortOrder = ['ASC', 'DESC'].includes(sortOrder.toUpperCase()) ? sortOrder.toUpperCase() : 'DESC';

    const offset = (page - 1) * limit;
    const readyUsers = await db.queryAll(`
      SELECT DISTINCT u.id, u.mobile, u.email, u.created_at,
             up.full_name, up.pancard, up.profile_completion_percent,
             up.eligibility_status,
             CASE 
               WHEN rp.user_id IS NOT NULL THEN 'Uploaded' 
               ELSE 'Missing' 
             END as residence_proof_status,
             CASE 
               WHEN rd.user_id IS NOT NULL THEN 'Provided' 
               ELSE 'Missing' 
             END as reference_status,
             CASE 
               WHEN bd.user_id IS NOT NULL THEN 'Added' 
               ELSE 'Missing' 
             END as bank_details_status,
             CASE 
               WHEN bs.user_id IS NOT NULL THEN 'Uploaded' 
               ELSE 'Missing' 
             END as bank_statement_status,
             CASE 
               WHEN la.user_id IS NOT NULL THEN 'Applied' 
               ELSE 'Ready to Apply' 
             END as application_status
      FROM ${TABLES.USERS} u
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
      LEFT JOIN ${TABLES.RESIDENCE_PROOFS} rp ON u.id = rp.user_id
      LEFT JOIN ${TABLES.REFERENCE_DETAILS} rd ON u.id = rd.user_id
      LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} bd ON u.id = bd.user_id
      LEFT JOIN ${TABLES.BANK_STATEMENTS} bs ON u.id = bs.user_id
      LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON u.id = la.user_id
      WHERE ${where}
      ORDER BY u.${safeSortBy} ${safeSortOrder}
      LIMIT ? OFFSET ?
    `, [...params, Number(limit), Number(offset)]);

    const totalResult = await db.query(`
      SELECT COUNT(DISTINCT u.id) as total
      FROM ${TABLES.USERS} u
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
      WHERE ${where}
    `, params);

    return {
      users: readyUsers.map(user => ({
        ...user,
        mobile: maskMobile(user.mobile),
        pancard: user.pancard ? maskPAN(user.pancard) : null
      })),
      pagination: formatPagination(page, limit, totalResult?.total || 0)
    };
  }

  async getAllUsersWithProgress(filters) {
    const { page = 1, limit = 20, search, progressFilter } = filters;

    let where = 'u.role = ?';
    const params = ['user'];

    const normalizedSearch = String(search || '').trim();
    if (normalizedSearch) {
      where += ' AND (u.mobile LIKE ? OR LOWER(up.full_name) LIKE LOWER(?) OR up.pancard LIKE ?)';
      const pattern = `%${normalizedSearch}%`;
      params.push(pattern, pattern, pattern);
    }

    // Filter by progress status
    if (progressFilter === 'not_started') {
      where += ' AND up.eligibility_status IS NULL';
    } else if (progressFilter === 'in_progress') {
      where += ' AND up.eligibility_status IS NOT NULL AND la.id IS NULL';
    } else if (progressFilter === 'completed') {
      where += ' AND la.id IS NOT NULL';
    }

    const offset = (page - 1) * limit;

    // Get users with their profile and application data
    const users = await db.queryAll(`
    SELECT 
      u.id,
      u.uuid,
      u.mobile,
      u.email,
      u.status,
      u.created_at,
      u.last_login,
      up.full_name,
      up.pancard,
      up.eligibility_status,
      up.profile_completion_percent,
      up.max_loan_amount,
      up.net_monthly_income,
      up.employment_type,
      la.id as application_id,
      la.lead_id,
      la.loan_account_number,
      la.application_status,
      la.principal_amount as loan_amount,
      la.created_at as application_date
    FROM ${TABLES.USERS} u
    LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
    LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON u.id = la.user_id 
      AND la.application_status NOT IN ('closed', 'rejected', 'cancelled')
    WHERE ${where}
    ORDER BY u.created_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `, params);

    if (!users || users.length === 0) {
      return { users: [], pagination: formatPagination(page, limit, 0) };
    }

    const userIds = users.map(u => u.id);

    const userIdPlaceholders = userIds.map(() => '?').join(',');

    // ✅ OPTIMIZATION: Bulk fetch all related data for the entire page
    const [allSteps, allKyc, allSelfies, allBankStatements, allResidenceProofs, allReferences, allBankDetails] = await Promise.all([
      db.queryAll(`SELECT user_id, step_name, step_status, completed_at FROM ${TABLES.APPLICATION_STEPS} WHERE user_id IN (${userIdPlaceholders}) ORDER BY step_order ASC`, [...userIds]),
      db.queryAll(`SELECT user_id, verification_status, aadhaar_name, verified_at FROM ${TABLES.EKYC_VERIFICATIONS} WHERE user_id IN (${userIdPlaceholders})`, [...userIds]),
      db.queryAll(`SELECT user_id, verification_status, uploaded_at FROM ${TABLES.SELFIE_UPLOADS} WHERE user_id IN (${userIdPlaceholders})`, [...userIds]),
      db.queryAll(`SELECT user_id, analysis_status, avg_monthly_balance, uploaded_at FROM ${TABLES.BANK_STATEMENTS} WHERE user_id IN (${userIdPlaceholders})`, [...userIds]),
      db.queryAll(`SELECT user_id, document_type, verification_status FROM ${TABLES.RESIDENCE_PROOFS} WHERE user_id IN (${userIdPlaceholders})`, [...userIds]),
      db.queryAll(`SELECT user_id, reference_name, reference_mobile FROM ${TABLES.REFERENCE_DETAILS} WHERE user_id IN (${userIdPlaceholders})`, [...userIds]),
      db.queryAll(`SELECT user_id, bank_name, account_number_masked, is_verified FROM ${TABLES.DISBURSAL_BANK_DETAILS} WHERE user_id IN (${userIdPlaceholders})`, [...userIds])
    ]);

    // Fast mapping helpers
    const groupByUserId = (items) => items.reduce((acc, item) => {
      if (!acc[item.user_id]) acc[item.user_id] = [];
      acc[item.user_id].push(item);
      return acc;
    }, {});

    const firstByUserId = (items) => items.reduce((acc, item) => {
      acc[item.user_id] = item;
      return acc;
    }, {});

    const stepsMap = groupByUserId(allSteps);
    const kycMap = firstByUserId(allKyc);
    const selfieMap = firstByUserId(allSelfies);
    const bankStatementMap = firstByUserId(allBankStatements);
    const residenceProofsMap = groupByUserId(allResidenceProofs);
    const referencesMap = groupByUserId(allReferences);
    const bankDetailsMap = firstByUserId(allBankDetails);

    const enrichedUsers = users.map(user => {
      const steps = stepsMap[user.id] || [];
      const kyc = kycMap[user.id];
      const selfie = selfieMap[user.id];
      const bankStatement = bankStatementMap[user.id];
      const residenceProofs = residenceProofsMap[user.id] || [];
      const references = referencesMap[user.id] || [];
      const bankDetails = bankDetailsMap[user.id];

      // Calculate step completion
      const stepProgress = {
        eligibility: steps.find(s => s.step_name === 'eligibility')?.step_status === 'completed',
        selfie: steps.find(s => s.step_name === 'selfie')?.step_status === 'completed',
        residence_proof: steps.find(s => s.step_name === 'residence_proof')?.step_status === 'completed',
        reference: steps.find(s => s.step_name === 'reference')?.step_status === 'completed',
        disbursal_bank: steps.find(s => s.step_name === 'disbursal_bank')?.step_status === 'completed',
        bank_statement: steps.find(s => s.step_name === 'bank_statement')?.step_status === 'completed',
      };

      const completedCount = Object.values(stepProgress).filter(Boolean).length;
      const totalSteps = 6;

      return {
        id: user.id,
        uuid: user.uuid,
        mobile: maskMobile(user.mobile),
        email: user.email ? maskEmail(user.email) : null,
        fullName: user.full_name || 'Not Provided',
        pancard: user.pancard ? maskPAN(user.pancard) : null,
        status: user.status,
        createdAt: user.created_at,
        lastLogin: user.last_login,

        // Profile Info
        eligibilityStatus: user.eligibility_status || 'not_checked',
        profileCompletion: user.profile_completion_percent || 0,
        maxLoanAmount: user.max_loan_amount || 0,
        monthlyIncome: user.net_monthly_income || 0,
        employmentType: user.employment_type || 'N/A',

        // Application Info
        hasApplication: !!user.application_id,
        applicationNumber: user.loan_account_number || user.lead_id || null,
        leadId: user.lead_id || null,
        loanAccountNumber: user.loan_account_number || null,
        applicationStatus: user.application_status || null,
        loanAmount: user.loan_amount || null,
        applicationDate: user.application_date || null,

        // Step-by-Step Progress
        stepProgress,
        completedSteps: completedCount,
        totalSteps,
        progressPercent: Math.round((completedCount / totalSteps) * 100),

        // Document Details
        documents: {
          kyc: kyc ? {
            status: kyc.verification_status,
            name: kyc.aadhaar_name,
            verifiedAt: kyc.verified_at
          } : null,
          selfie: selfie ? {
            status: selfie.verification_status,
            uploadedAt: selfie.uploaded_at
          } : null,
          bankStatement: bankStatement ? {
            status: bankStatement.analysis_status,
            avgBalance: bankStatement.avg_monthly_balance,
            uploadedAt: bankStatement.uploaded_at
          } : null,
          residenceProofs: residenceProofs.map(p => ({
            type: p.document_type,
            status: p.verification_status
          })),
          references: references.map(r => ({
            name: r.reference_name,
            mobile: maskMobile(r.reference_mobile)
          })),
          bankDetails: bankDetails ? {
            bankName: bankDetails.bank_name,
            accountMasked: bankDetails.account_number_masked,
            isVerified: bankDetails.is_verified === 1
          } : null
        },

        // Overall Status
        overallStatus: user.application_id ? 'Application Submitted' :
          completedCount === totalSteps ? 'Ready to Apply' :
            completedCount > 0 ? 'In Progress' :
              'Not Started'
      };
    });

    // Get total count
    const totalResult = await db.query(`
    SELECT COUNT(*) as total
    FROM ${TABLES.USERS} u
    LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
    LEFT JOIN ${TABLES.LOAN_APPLICATIONS} la ON u.id = la.user_id 
      AND la.application_status NOT IN ('closed', 'rejected', 'cancelled')
    WHERE ${where}
  `, params);

    return {
      users: enrichedUsers,
      pagination: formatPagination(page, limit, totalResult?.total || 0)
    };
  }

  /**
   * Get Single User Complete Details (For Admin)
   */
  async getUserCompleteDetails(userId) {
    // Get user basic info
    const user = await db.select(TABLES.USERS, 'id, uuid, mobile, email, status, two_factor_enabled, last_login, created_at', 'id = ?', [userId]);
    if (!user) {
      throw new Error('User not found');
    }

    // Fetch ALL related data
    const results = await Promise.allSettled([
      db.select(TABLES.USER_PROFILES, 'id, user_id, full_name, pancard, dob, gender, personal_email, mobile, employment_type, company_name, net_monthly_income, pincode, city, state, eligibility_status, profile_completion_percent, max_loan_amount', 'user_id = ?', [userId]),
      db.select(TABLES.EKYC_VERIFICATIONS, 'id, user_id, verification_status, aadhaar_name, aadhaar_number_masked, verified_at', 'user_id = ?', [userId]),
      db.select(TABLES.SELFIE_UPLOADS, 'id, user_id, status, verification_status, uploaded_at, face_match_score, face_match_status, liveness_check, latitude, longitude, wf_status, wf_reason_code, wf_customer_message', 'user_id = ? ORDER BY id DESC LIMIT 1', [userId]),
      db.select(TABLES.BANK_STATEMENTS, 'id, user_id, bank_name, account_number, analysis_status, uploaded_at', 'user_id = ?', [userId]),
      db.select(TABLES.DISBURSAL_BANK_DETAILS, 'id, user_id, bank_name, account_number_masked, is_verified, penny_drop_status', 'user_id = ?', [userId]),
      db.selectAll(TABLES.REFERENCE_DETAILS, 'id, user_id, reference_name, reference_mobile, reference_relationship', 'user_id = ?', [userId]),
      db.selectAll(TABLES.RESIDENCE_PROOFS, 'id, user_id, document_type, address_line1, city, state, pincode, verification_status', 'user_id = ? AND source_document_id IS NULL', [userId]),
      db.selectAll(TABLES.LOAN_APPLICATIONS, 'id, user_id, lead_id, loan_account_number, principal_amount, approved_amount, application_status, created_at, purpose, tenure_days, applied_interest_rate_daily, total_repayment_amount', 'user_id = ?', [userId], 'ORDER BY created_at DESC'),
      db.selectAll(TABLES.APPLICATION_STEPS, 'step_name, step_status, completed_at', 'user_id = ?', [userId], 'ORDER BY step_order ASC'),
      db.selectAll(TABLES.DISBURSEMENTS, 'id, amount, status, disbursed_at', 'user_id = ?', [userId]),
      db.selectAll(TABLES.REPAYMENTS, 'id, amount, status, due_date', 'user_id = ?', [userId]),
      db.query(`
        SELECT r.id, r.referrer_id, r.referred_id, r.status, r.created_at, up.full_name as referred_name 
        FROM tbl_referrals r 
        LEFT JOIN tbl_user_profiles up ON r.referred_id = up.user_id 
        WHERE r.referrer_id = ?`, [userId])
    ]);

    const [
      profile,
      kyc,
      selfie,
      bankStatement,
      bankDetails,
      references,
      residenceProofs,
      applications,
      applicationSteps,
      disbursements,
      repayments,
      referrals
    ] = results.map((r, idx) => {
      if (r.status === 'fulfilled') return r.value;
      // Indices 5-11 are array-returning queries (selectAll or query)
      if (idx >= 5) return [];
      return null;
    });
    return {
      user: {
        id: user.id,
        uuid: user.uuid,
        mobile: user.mobile,
        email: user.email,
        status: user.status,
        twoFactorEnabled: user.two_factor_enabled === 1,
        createdAt: user.created_at,
        lastLogin: user.last_login
      },
      profile,
      kyc,
      selfie,
      bankStatement,
      bankDetails,
      references,
      residenceProofs,
      applications,
      applicationSteps,
      disbursements,
      repayments,
      referrals,

      // Summary
      summary: {
        hasEligibility: !!profile,
        isEligible: profile?.eligibility_status === 'eligible',
        completedSteps: (applicationSteps || []).filter(s => s.step_status === 'completed').length,
        totalApplications: (applications || []).length,
        activeApplication: (applications || []).find(a => !['closed', 'rejected', 'cancelled'].includes(a.application_status)),
        totalDisbursed: (disbursements || []).reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0),
        totalRepaid: (repayments || []).reduce((sum, r) => sum + (parseFloat(r.amount) || 0), 0),
        referralCount: (referrals || []).length,
        totalReferralRewards: (referrals || []).reduce((sum, r) => sum + (r.status === 'rewarded' ? parseFloat(r.discount_amount || 0) : 0), 0)
      }
    };
  }

  async sendOfficeEmailOTP(userId, officeEmail) {
    const email = normalizeEmail(officeEmail);
    if (!email || !isValidEmail(email)) {
      throw new Error('Please enter a valid office email address.');
    }

    const otp = generateOTP(6);
    const expiryMinutes = emailOtpExpiryMinutes || otpExpiryMinutes || 10;
    const expiresAt = moment().utc().add(expiryMinutes, 'minutes').format('YYYY-MM-DD HH:mm:ss');

    await db.delete(TABLES.OTPS, 'user_id = ? AND otp_type = ?', [userId, 'verify_office_email']);

    await db.insert(TABLES.OTPS, {
      user_id: userId,
      otp,
      otp_type: 'verify_office_email',
      email,
      expires_at: expiresAt
    });

    const profile = await db.select(TABLES.USER_PROFILES, 'full_name', 'user_id = ?', [userId]);
    const name = profile?.full_name || 'Customer';

    await sendOfficeEmailOtpMail(email, otp, name);

    return { success: true, message: 'OTP sent to office email', officeEmail: email };
  }

  async verifyOfficeEmailOTP(userId, otp, officeEmail) {
    const submittedOtp = String(otp || '').trim();
    if (!submittedOtp || submittedOtp.length !== 6) {
      throw new Error('Please enter the 6-digit OTP sent to the office email.');
    }

    const otpRecord = await db.query(`
      SELECT id, otp, email FROM ${TABLES.OTPS}
      WHERE user_id = ? AND otp_type = ? AND is_used = 0 AND expires_at > UTC_TIMESTAMP()
      ORDER BY id DESC LIMIT 1
    `, [userId, 'verify_office_email']);

    if (!otpRecord || String(otpRecord.otp) !== submittedOtp) {
      throw new Error('Invalid or expired OTP');
    }

    const verifiedEmail = normalizeEmail(officeEmail) || normalizeEmail(otpRecord.email);
    if (!verifiedEmail || !isValidEmail(verifiedEmail)) {
      throw new Error('Please enter a valid office email address.');
    }

    await db.update(TABLES.OTPS, { is_used: 1 }, 'id = ?', [otpRecord.id]);

    await db.update(TABLES.USER_PROFILES, {
      office_email: verifiedEmail,
      office_email_verified: 1
    }, 'user_id = ?', [userId]);

    const { clearApplicationDetailCache } = require('../applications/applicationCache');
    const apps = await db.queryAll(
      `SELECT id FROM ${TABLES.LOAN_APPLICATIONS} WHERE user_id = ?`,
      [userId]
    );
    (apps || []).forEach((row) => clearApplicationDetailCache(row.id));

    return { success: true, message: 'Office email verified successfully' };
  }

  async verifyOfficeEmailViaAPI(userId, officeEmail) {
    const email = normalizeEmail(officeEmail);
    if (!email || !isValidEmail(email)) {
      throw new Error('Please enter a valid office email address.');
    }

    const quickEmailVerificationService = require('../../../../services/verification/quickEmailVerificationService');
    const verification = await quickEmailVerificationService.verifyEmail(email);

    if (verification.result === 'invalid') {
      const hint = verification.did_you_mean ? ` Did you mean ${verification.did_you_mean}?` : '';
      throw new Error(`Office email could not be verified (undeliverable or invalid domain).${hint}`);
    }

    if (verification.disposable) {
      throw new Error('Disposable or temporary email domains are not allowed as office email.');
    }

    // Update user profile with verified office email
    await db.update(TABLES.USER_PROFILES, {
      office_email: email,
      office_email_verified: 1
    }, 'user_id = ?', [userId]);

    const { clearApplicationDetailCache } = require('../applications/applicationCache');
    const apps = await db.queryAll(
      `SELECT id FROM ${TABLES.LOAN_APPLICATIONS} WHERE user_id = ?`,
      [userId]
    );
    (apps || []).forEach((row) => clearApplicationDetailCache(row.id));

    return {
      success: true,
      message: 'Official email verified successfully via QuickEmailVerification',
      officeEmail: email,
      verification
    };
  }

}

const _instance = new ExporterClass();
module.exports = {};
for (const method of Object.getOwnPropertyNames(ExporterClass.prototype)) {
  if (method !== 'constructor') {
    module.exports[method] = _instance[method].bind(_instance);
  }
}
