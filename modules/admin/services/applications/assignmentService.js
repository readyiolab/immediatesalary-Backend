const {
  db, moment, TABLES, APPLICATION_STATUS, logAdminActivity, logAdminActivityBatch,
  calculateLoanDetails, formatPagination, ledgerService, rabbitmqService, eventService,
  sendDisbursementEmail, sendLoanDisbursedEmail, maskMobile, maskPAN, maskAccountNumber,
  MESSAGE_TYPES, queryLib,
} = require('../shared/shared');
const {
  crypto, path, productService, redis, enrichSelfieRecord, enrichKycRecord, enrichMediaField,
  normalizeEmail, assertPersonalEmailAvailableForUser, resolveApplicationRef, clearCache,
  assignLeadIds, assignLoanAccountNumber, shouldIssueLoanAccount, autoAssignCreditManagers,
  assignCreditManager, assignCreditManagerOnSubmit, canFillApplication, s3Service, validateUploadFile,
  repeatCustomerExists, REPEAT_CUSTOMER_EXISTS, REPEAT_CUSTOMER_FILTER_EXISTS, REPEAT_FILTER_HINT,
  ADMIN_DOC_COLUMNS, ADMIN_LOAN_APP_COLUMNS,
} = require('../shared/loanShared');
const {
  APP_DETAIL_L1, APP_DETAIL_TTL_MS, APP_DETAIL_REDIS_TTL_SEC,
  STATUS_COUNTS_L1, STATUS_COUNTS_TTL_MS,
  ROLE_VIEW_STATUSES_L1, ROLE_VIEW_STATUSES_TTL_MS,
  appDetailCacheKey, clearApplicationDetailCache,
} = require('./applicationCache');
const { balancedDistribute } = require('../allocation/allocationHelper');
const { TELECALLER_OPEN, isTelecallerAssignable } = require('../../../loan/services/journey/reportStageMap');
const { recordAssignment } = require('../../../loan/services/journey/stageEventService');

const TELECALLER_INACTIVE_HOURS = Math.max(1, parseInt(process.env.TELECALLER_INACTIVE_HOURS, 10) || 4);
const TELECALLER_VIEW_ONLY_STATUSES = new Set(['disbursed', 'rejected', 'closed', 'cancelled', 'offer_rejected']);

module.exports = {
  async assignBatchApplications(adminId, count, status, assignedBy) {
    const query = `
      SELECT id FROM ${TABLES.LOAN_APPLICATIONS} 
      WHERE (assigned_to IS NULL OR assigned_to = 0)
      AND application_status = ? 
      ORDER BY created_at ASC 
      LIMIT ?
    `;
    const applications = await db.queryAll(query, [status, parseInt(count)]);

    if (!applications || applications.length === 0) {
      return { assignedCount: 0 };
    }

    const applicationIds = applications.map(app => app.id);

    const token = crypto.randomBytes(32).toString('hex');
    await db.queryAll(`
      UPDATE ${TABLES.LOAN_APPLICATIONS} 
      SET assigned_to = ?, assigned_at = NOW(), assisted_token = COALESCE(assisted_token, ?), updated_at = NOW() 
      WHERE id IN (${applicationIds.map(() => '?').join(',')})
    `, [adminId, token, ...applicationIds]);

    const auditEntries = [];
    for (const appId of applicationIds) {
      auditEntries.push({
        adminId: assignedBy,
        actionType: 'BATCH_ASSIGN_APPLICATION',
        targetTable: TABLES.LOAN_APPLICATIONS,
        targetId: appId,
        targetUserId: null,
        oldData: null,
        newData: { assigned_to: adminId },
      });
    }

    if (auditEntries.length > 0) {
      await logAdminActivityBatch(auditEntries).catch((e) =>
        console.error('[BatchAssign] Audit log batch insert failed:', e.message)
      );
    }

    return { assignedCount: applicationIds.length };
  },

  async autoAssignApplications(status, assignedBy) {
    const loadStatuses = TELECALLER_OPEN;
    if (status && !isTelecallerAssignable(status)) {
      return {
        success: true,
        message: 'Status is not telecaller-assignable',
        totalAssigned: 0,
        distribution: {},
      };
    }
    const telecallers = await db.queryAll(`
      SELECT a.id, a.full_name,
             (SELECT COUNT(*) FROM tbl_loan_applications
              WHERE assigned_to = a.id
                AND application_status IN (${loadStatuses.map(() => '?').join(',')})) AS current_load
      FROM tbl_admins a
      JOIN tbl_roles r ON a.role_id = r.id
      WHERE r.role_code = 'telecaller' AND a.status = 'active'
      ORDER BY current_load ASC, a.id ASC
    `, loadStatuses);

    if (!telecallers || telecallers.length === 0) {
      return { success: false, message: 'No active telecallers found for assignment', totalAssigned: 0 };
    }

    const statusFilter = status
      ? 'AND application_status = ?'
      : `AND application_status IN (${loadStatuses.map(() => '?').join(',')})`;
    const statusParams = status ? [status] : loadStatuses;

    const applications = await db.queryAll(
      `SELECT id FROM tbl_loan_applications
       WHERE (assigned_to IS NULL OR assigned_to = 0)
       ${statusFilter}
       ORDER BY created_at ASC`,
      statusParams
    );

    if (!applications || applications.length === 0) {
      return { success: true, message: 'No unassigned applications found', totalAssigned: 0, distribution: {} };
    }

    const appIds = applications.map((a) => a.id);
    const assignments = balancedDistribute(appIds, telecallers);
    const assignedCounts = {};
    const auditLogRows = [];

    for (const [telecallerId, telecallerAppIds] of Object.entries(assignments)) {
      if (telecallerAppIds.length === 0) continue;

      const placeholders = telecallerAppIds.map(() => '?').join(',');
      await db.query(
        `UPDATE tbl_loan_applications
         SET assigned_to = ?, assigned_at = NOW(), abandoned_at = NULL,
             assisted_token = COALESCE(assisted_token, CONCAT(SUBSTR(MD5(RAND()), 1, 32), SUBSTR(MD5(RAND()), 1, 32))),
             updated_at = NOW()
         WHERE id IN (${placeholders})`,
        [Number(telecallerId), ...telecallerAppIds]
      );
      assignedCounts[telecallerId] = telecallerAppIds.length;

      for (const appId of telecallerAppIds) {
        await recordAssignment({
          applicationId: appId,
          stage: 'telecaller',
          ownerAdminId: Number(telecallerId),
          actorAdminId: assignedBy || null,
        }).catch((e) => console.error('[StageEvent] tele auto-assign:', e.message));
        if (assignedBy) {
          auditLogRows.push([assignedBy, 'AUTO_ASSIGN_APPLICATION', 'tbl_loan_applications', appId, JSON.stringify({ assigned_to: Number(telecallerId) })]);
        }
      }
    }

    if (auditLogRows.length > 0) {
      const logPlaceholders = auditLogRows.map(() => '(?, ?, ?, ?, ?)').join(',');
      db.query(
        `INSERT INTO ${TABLES.ADMIN_ACTIVITY_LOGS} (admin_id, action_type, target_table, target_id, metadata) VALUES ${logPlaceholders}`,
        auditLogRows.flat()
      ).catch((e) => console.error('[AutoAssign] Audit log batch insert failed:', e.message));
    }

    return {
      success: true,
      totalAssigned: appIds.length,
      distribution: assignedCounts,
    };
  },

  async lockApplication(applicationRef, adminId, role) {
    const applicationId = await resolveApplicationRef(applicationRef);
    // ✅ EXCLUSIVE TO TELECALLER: Admins/SuperAdmins are never blocked and never trigger locks
    if (role !== 'telecaller') {
      return { success: true, message: 'Bypassing lock for non-telecaller role' };
    }

    // Telecallers only view these (e.g. to download documents) — a lock would block other telecallers
    const current = await db.query(
      `SELECT application_status FROM ${TABLES.LOAN_APPLICATIONS} WHERE id = ?`,
      [applicationId]
    );
    if (TELECALLER_VIEW_ONLY_STATUSES.has(String(current?.application_status || '').toLowerCase())) {
      return { success: true, message: 'View-only — no lock' };
    }

    // 🚀 ATOMIC LOCKING: One query checks status, handles 15-min timeout, and sets new holder
    // This reduces the 'happy path' latency by 2x-3x.
    const result = await db.update(
      TABLES.LOAN_APPLICATIONS,
      {
        locked_by: adminId,
        locked_at: moment().format('YYYY-MM-DD HH:mm:ss')
      },
      'id = ? AND (locked_by IS NULL OR locked_by = ? OR locked_at < DATE_SUB(NOW(), INTERVAL 15 MINUTE))',
      [applicationId, adminId]
    );

    if (result.affected_rows === 1) {
      await db.query(
        `UPDATE ${TABLES.LOAN_APPLICATIONS}
         SET application_started_at = COALESCE(application_started_at, NOW())
         WHERE id = ?`,
        [applicationId]
      ).catch(() => {});
      return { success: true, locked_at: new Date() };
    }

    // Fail-fast logic: If atomic lock failed, retrieve locker info to notify current user
    const app = await db.query(`SELECT locked_by FROM ${TABLES.LOAN_APPLICATIONS} WHERE id = ?`, [applicationId]);
    if (app && app.locked_by) {
      const admin = await db.query(`SELECT full_name FROM tbl_admins WHERE id = ?`, [app.locked_by]);
      throw new Error(`ALREADY_LOCKED: Application is currently being handled by ${admin?.full_name || 'another admin'}`);
    }

    return { success: true };
  },

  async unlockApplication(applicationRef, adminId) {
    const applicationId = await resolveApplicationRef(applicationRef);
    await db.query(`
      UPDATE tbl_loan_applications 
      SET locked_by = NULL, locked_at = NULL 
      WHERE id = ? AND locked_by = ?
    `, [applicationId, adminId]);
    return { success: true };
  },

  async reassignStagnantApplications() {
    const hours = TELECALLER_INACTIVE_HOURS;
    const stagnant = await db.queryAll(
      `SELECT la.id, la.assigned_to
       FROM ${TABLES.LOAN_APPLICATIONS} la
       WHERE la.assigned_to IS NOT NULL AND la.assigned_to > 0
         AND la.application_status IN (${TELECALLER_OPEN.map(() => '?').join(',')})
         AND la.updated_at < DATE_SUB(NOW(), INTERVAL ? HOUR)
         AND (la.locked_at IS NULL OR la.locked_at < DATE_SUB(NOW(), INTERVAL ? HOUR))
         AND (la.last_call_at IS NULL OR la.last_call_at < DATE_SUB(NOW(), INTERVAL ? HOUR))
         AND NOT EXISTS (
           SELECT 1 FROM ${TABLES.APPLICATION_STEPS} s
           WHERE s.loan_application_id = la.id
             AND COALESCE(s.updated_at, s.completed_at) >= DATE_SUB(NOW(), INTERVAL ? HOUR)
         )`,
      [...TELECALLER_OPEN, hours, hours, hours, hours]
    );

    if (!stagnant?.length) {
      return { reassignedCount: 0, unassignedCount: 0, totalAssigned: 0 };
    }

    const ids = stagnant.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(',');
    await db.query(
      `UPDATE ${TABLES.LOAN_APPLICATIONS}
       SET assigned_to = NULL, abandoned_at = COALESCE(abandoned_at, NOW()),
           locked_by = NULL, locked_at = NULL, updated_at = NOW()
       WHERE id IN (${placeholders})`,
      ids
    );

    for (const row of stagnant) {
      await recordAssignment({
        applicationId: row.id,
        stage: 'telecaller',
        ownerAdminId: null,
        previousOwnerAdminId: row.assigned_to,
        actorAdminId: null,
      }).catch((e) => console.error('[StageEvent] sla unassign:', e.message));
    }

    const redistributed = await this.autoAssignApplications(null, 0);
    return {
      unassignedCount: ids.length,
      reassignedCount: redistributed.totalAssigned || 0,
      totalAssigned: redistributed.totalAssigned || 0,
      distribution: redistributed.distribution || {},
    };
  },

  async assignApplication(applicationId, adminId, assignedBy) {
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, application_status, assigned_to',
      'id = ?',
      [applicationId]
    );
    if (!application) {
      throw new Error('Application not found');
    }

    if ([APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.CLOSED].includes(application.application_status)) {
      throw new Error(`Cannot assign a terminal application (${application.application_status.replace(/_/g, ' ')}).`);
    }

    if (Number(application.assigned_to) === Number(adminId)) {
      const err = new Error('Lead is already assigned to this Telecaller');
      err.statusCode = 400;
      throw err;
    }

    const admin = await db.select(TABLES.ADMINS, 'id', 'id = ?', [adminId]);
    if (!admin) {
      throw new Error('Target admin not found');
    }

    const previous = Number(application.assigned_to || 0) || null;
    const token = crypto.randomBytes(32).toString('hex');
    await db.update(TABLES.LOAN_APPLICATIONS, {
      assigned_to: adminId,
      assigned_at: new Date(),
      abandoned_at: null,
      assisted_token: token,
      updated_at: new Date()
    }, 'id = ?', [applicationId]);

    await recordAssignment({
      applicationId,
      stage: 'telecaller',
      ownerAdminId: adminId,
      previousOwnerAdminId: previous,
      actorAdminId: assignedBy || null,
      toStatus: application.application_status,
    }).catch((e) => console.error('[StageEvent] tele assign:', e.message));

    await logAdminActivity(
      assignedBy,
      'ASSIGN_APPLICATION',
      TABLES.LOAN_APPLICATIONS,
      applicationId,
      null,
      { assigned_to: previous },
      { assigned_to: adminId }
    );

    return { success: true };
  },

  async markTelecallerAbsent(telecallerId, actorAdminId) {
    const id = Number(telecallerId);
    if (!id) {
      const err = new Error('telecallerId is required');
      err.statusCode = 400;
      throw err;
    }

    const telecaller = await db.query(
      `SELECT a.id, a.full_name, a.status, r.role_code
       FROM ${TABLES.ADMINS} a
       JOIN ${TABLES.ROLES} r ON a.role_id = r.id
       WHERE a.id = ?`,
      [id]
    );
    if (!telecaller) {
      const err = new Error('Telecaller not found');
      err.statusCode = 404;
      throw err;
    }
    if (telecaller.role_code !== 'telecaller') {
      const err = new Error('Target admin is not a telecaller');
      err.statusCode = 400;
      throw err;
    }

    await db.update(TABLES.ADMINS, { status: 'inactive' }, 'id = ?', [id]);

    const openLeads = await db.queryAll(
      `SELECT id, assigned_to FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE assigned_to = ?
         AND application_status IN (${TELECALLER_OPEN.map(() => '?').join(',')})`,
      [id, ...TELECALLER_OPEN]
    );

    let unassignedCount = 0;
    if (openLeads?.length) {
      const ids = openLeads.map((r) => r.id);
      const placeholders = ids.map(() => '?').join(',');
      await db.query(
        `UPDATE ${TABLES.LOAN_APPLICATIONS}
         SET assigned_to = NULL, abandoned_at = COALESCE(abandoned_at, NOW()),
             locked_by = NULL, locked_at = NULL, updated_at = NOW()
         WHERE id IN (${placeholders})`,
        ids
      );
      unassignedCount = ids.length;

      for (const row of openLeads) {
        await recordAssignment({
          applicationId: row.id,
          stage: 'telecaller',
          ownerAdminId: null,
          previousOwnerAdminId: row.assigned_to,
          actorAdminId: actorAdminId || null,
        }).catch((e) => console.error('[StageEvent] mark absent unassign:', e.message));
      }
    }

    await logAdminActivity(
      actorAdminId,
      'MARK_TELECALLER_ABSENT',
      TABLES.ADMINS,
      id,
      null,
      { status: telecaller.status },
      { status: 'inactive', unassignedCount }
    );

    const redistributed = await this.autoAssignApplications(null, actorAdminId || 0);
    return {
      telecallerId: id,
      status: 'inactive',
      unassignedCount,
      redistributed: redistributed.totalAssigned || 0,
      distribution: redistributed.distribution || {},
      autoAssignMessage: redistributed.message || null,
    };
  },

  async markTelecallerAvailable(telecallerId, actorAdminId) {
    const id = Number(telecallerId);
    if (!id) {
      const err = new Error('telecallerId is required');
      err.statusCode = 400;
      throw err;
    }

    const telecaller = await db.query(
      `SELECT a.id, a.full_name, a.status, r.role_code
       FROM ${TABLES.ADMINS} a
       JOIN ${TABLES.ROLES} r ON a.role_id = r.id
       WHERE a.id = ?`,
      [id]
    );
    if (!telecaller) {
      const err = new Error('Telecaller not found');
      err.statusCode = 404;
      throw err;
    }
    if (telecaller.role_code !== 'telecaller') {
      const err = new Error('Target admin is not a telecaller');
      err.statusCode = 400;
      throw err;
    }

    await db.update(TABLES.ADMINS, { status: 'active' }, 'id = ?', [id]);

    await logAdminActivity(
      actorAdminId,
      'MARK_TELECALLER_AVAILABLE',
      TABLES.ADMINS,
      id,
      null,
      { status: telecaller.status },
      { status: 'active' }
    );

    return { telecallerId: id, status: 'active' };
  },

  async reassignTelecallerApplications(applicationIds, toAdminId, actorAdminId) {
    const ids = (Array.isArray(applicationIds) ? applicationIds : [])
      .map((x) => Number(x))
      .filter((x) => x > 0);
    const targetId = Number(toAdminId);

    if (!ids.length) {
      const err = new Error('applicationIds are required');
      err.statusCode = 400;
      throw err;
    }
    if (!targetId) {
      const err = new Error('adminId is required');
      err.statusCode = 400;
      throw err;
    }

    const target = await db.query(
      `SELECT a.id, a.status, r.role_code
       FROM ${TABLES.ADMINS} a
       JOIN ${TABLES.ROLES} r ON a.role_id = r.id
       WHERE a.id = ?`,
      [targetId]
    );
    if (!target) {
      const err = new Error('Target telecaller not found');
      err.statusCode = 404;
      throw err;
    }
    if (target.role_code !== 'telecaller') {
      const err = new Error('Target admin is not a telecaller');
      err.statusCode = 400;
      throw err;
    }
    if (target.status !== 'active') {
      const err = new Error('Target telecaller is not active');
      err.statusCode = 400;
      throw err;
    }

    const placeholders = ids.map(() => '?').join(',');
    const apps = await db.queryAll(
      `SELECT id, application_status, assigned_to
       FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE id IN (${placeholders})`,
      ids
    );

    if (!apps?.length) {
      const err = new Error('No applications found');
      err.statusCode = 404;
      throw err;
    }

    const terminal = [
      APPLICATION_STATUS.REJECTED,
      APPLICATION_STATUS.OFFER_REJECTED,
      APPLICATION_STATUS.CLOSED,
    ];
    const openSet = new Set(TELECALLER_OPEN);
    const eligible = [];
    for (const app of apps) {
      if (terminal.includes(app.application_status)) {
        const err = new Error(
          `Cannot reassign terminal application ${app.id} (${String(app.application_status).replace(/_/g, ' ')})`
        );
        err.statusCode = 400;
        throw err;
      }
      if (!openSet.has(app.application_status)) {
        const err = new Error(
          `Can only reassign draft / pending eligibility leads (application ${app.id})`
        );
        err.statusCode = 400;
        throw err;
      }
      if (Number(app.assigned_to) === targetId) continue;
      eligible.push(app);
    }

    if (!eligible.length) {
      return { reassignedCount: 0, skippedSameOwner: apps.length };
    }

    const eligibleIds = eligible.map((a) => a.id);
    const token = crypto.randomBytes(32).toString('hex');
    const elPlaceholders = eligibleIds.map(() => '?').join(',');
    await db.query(
      `UPDATE ${TABLES.LOAN_APPLICATIONS}
       SET assigned_to = ?, assigned_at = NOW(), abandoned_at = NULL,
           assisted_token = COALESCE(assisted_token, ?),
           locked_by = NULL, locked_at = NULL, updated_at = NOW()
       WHERE id IN (${elPlaceholders})`,
      [targetId, token, ...eligibleIds]
    );

    for (const app of eligible) {
      const previous = Number(app.assigned_to || 0) || null;
      await recordAssignment({
        applicationId: app.id,
        stage: 'telecaller',
        ownerAdminId: targetId,
        previousOwnerAdminId: previous,
        actorAdminId: actorAdminId || null,
        toStatus: app.application_status,
      }).catch((e) => console.error('[StageEvent] tele reassign:', e.message));

      await logAdminActivity(
        actorAdminId,
        'REASSIGN_TELECALLER_APPLICATION',
        TABLES.LOAN_APPLICATIONS,
        app.id,
        null,
        { assigned_to: previous },
        { assigned_to: targetId }
      );
    }

    return { reassignedCount: eligibleIds.length, targetAdminId: targetId };
  },

  /**
   * Mint or reuse assisted_token for telecaller Fill on incomplete apps only.
   */
  async ensureAssistedToken(applicationRef, staff = {}) {
    if (staff && (staff.id || staff.role || staff.role_code) && !canFillApplication(staff)) {
      const err = new Error('Only Telecallers can fill or create the customer application.');
      err.statusCode = 403;
      throw err;
    }
    const applicationId = await resolveApplicationRef(applicationRef);
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, assisted_token, application_status',
      'id = ?',
      [applicationId]
    );
    if (!application) {
      throw new Error('Application not found');
    }

    const fillable = [APPLICATION_STATUS.DRAFT, APPLICATION_STATUS.PENDING_ELIGIBILITY];
    if (!fillable.includes(application.application_status)) {
      throw new Error(
        'Assisted fill is only available for incomplete applications (draft / pending eligibility).'
      );
    }

    if (application.assisted_token) {
      return {
        assistedToken: application.assisted_token,
        applicationId: application.id,
      };
    }

    const token = crypto.randomBytes(32).toString('hex');
    await db.query(
      `UPDATE ${TABLES.LOAN_APPLICATIONS}
       SET assisted_token = ?, updated_at = NOW()
       WHERE id = ? AND assisted_token IS NULL`,
      [token, applicationId]
    );

    const refreshed = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, assisted_token',
      'id = ?',
      [applicationId]
    );
    if (!refreshed?.assisted_token) {
      throw new Error('Failed to create assisted fill token');
    }

    return {
      assistedToken: refreshed.assisted_token,
      applicationId: refreshed.id,
    };
  },

  async submitAssistedApplication(adminId, applicationData) {
    const { applicationId, userId, loanAmount, tenureDays, purpose, pancard, dob, gender, personalEmail, employmentType, companyName, companyType, netMonthlyIncome, nextSalaryDate, pincode, city, state, isFinal } = applicationData;

    // 1. Determine Target User ID
    let targetUserId = userId;

    if (applicationId) {
      const app = await db.select(TABLES.LOAN_APPLICATIONS, 'user_id', 'id = ?', [applicationId]);
      if (!app) throw new Error('Application not found');
      targetUserId = app.user_id;
    }

    if (!targetUserId) throw new Error('User ID required');

    let normalizedPersonalEmail = personalEmail ? normalizeEmail(personalEmail) : undefined;
    if (normalizedPersonalEmail) {
      normalizedPersonalEmail = await assertPersonalEmailAvailableForUser(
        targetUserId,
        normalizedPersonalEmail
      );
    }

    // 2. Update User Profile if data is provided (tbl_user_profiles)
    const profileData = {
      pancard: pancard,
      dob: dob,
      gender: gender,
      personal_email: normalizedPersonalEmail,
      employment_type: employmentType,
      company_name: companyName,
      company_type: companyType,
      net_monthly_income: netMonthlyIncome,
      next_salary_date: nextSalaryDate,
      pincode: pincode,
      city: city,
      state: state
    };

    // Remove undefined keys
    Object.keys(profileData).forEach(key => profileData[key] === undefined && delete profileData[key]);

    if (Object.keys(profileData).length > 0) {
      const existingProfile = await db.select(TABLES.USER_PROFILES, 'id', 'user_id = ?', [targetUserId]);
      if (existingProfile) {
        await db.update(TABLES.USER_PROFILES, profileData, 'user_id = ?', [targetUserId]);
      } else {
        await db.insert(TABLES.USER_PROFILES, { ...profileData, user_id: targetUserId });
      }
    }

    // 3. Create or Update Loan Application
    let resultId = applicationId;
    const loanData = {
      principal_amount: loanAmount || applicationData.requestedAmount,
      tenure_days: tenureDays,
      purpose: purpose,
      application_type: 'assisted',
      submitted_by: adminId,
    };

    // Remove undefined keys to prevent SQL issues
    Object.keys(loanData).forEach(key => loanData[key] === undefined && delete loanData[key]);

    if (applicationId) {
      // Only update status if it's currently draft and final submit is requested
      const app = await db.select(TABLES.LOAN_APPLICATIONS, 'application_status', 'id = ?', [applicationId]);
      if (app.application_status === 'draft' && isFinal !== false) {
        // ── Step-Completion Validation ──────────────────────────────
        // All required steps must be completed before submission
        const REQUIRED_STEPS = ['eligibility', 'selfie', 'ekyc', 'reference', 'disbursal_bank', 'bank_statement'];

        const completedSteps = await db.selectAll(
          'tbl_application_steps', 'step_name',
          'loan_application_id = ? AND step_status = ?',
          [applicationId, 'completed']
        );
        const completedNames = (completedSteps || []).map(s => s.step_name);

        const missingSteps = REQUIRED_STEPS.filter(s => !completedNames.includes(s));
        if (missingSteps.length > 0) {
          const labels = {
            eligibility: 'Eligibility Check',
            selfie: 'Selfie Upload',
            ekyc: 'eKYC Verification',
            reference: 'Reference Details',
            disbursal_bank: 'Bank Account Details',
            bank_statement: 'Bank Statement Upload'
          };
          const missingLabels = missingSteps.map(s => labels[s] || s).join(', ');
          throw new Error(`Cannot submit: the following steps are not completed — ${missingLabels}`);
        }
        // ── End Validation ──────────────────────────────────────────

        loanData.application_status = 'submitted';
        loanData.submitted_at = new Date();
        loanData.application_completed_at = new Date();
      }

      if (loanData.principal_amount && loanData.tenure_days) {
        const details = calculateLoanDetails(loanData.principal_amount, loanData.tenure_days, 1.0, 6);

        // Map details to DB columns
        Object.assign(loanData, {
          principal_amount: details.principal,
          tenure_days: details.tenureDays,
          interest_rate_per_day: details.interestRatePerDay,
          interest_amount: details.interestAmount,
          processing_fee_percent: details.processingFeePercent,
          processing_fee_amount: details.processingFee,
          total_payable: details.totalPayable,
          disbursement_amount: details.disbursalAmount,
          due_date: details.dueDate
        });
      }

      await db.update(TABLES.LOAN_APPLICATIONS, loanData, 'id = ?', [applicationId]);
      if (loanData.application_status === 'submitted') {
        assignCreditManagerOnSubmit(applicationId, adminId).catch((e) => console.error('[CreditAssign] assisted submit:', e.message));
      }
    } else {
      const existingApp = await db.select(TABLES.LOAN_APPLICATIONS, 'id', 'user_id = ? AND application_status NOT IN (?, ?, ?)',
        [targetUserId, 'rejected', 'closed', 'disbursed']);

      if (existingApp) throw new Error('User already has an active application');

      loanData.user_id = targetUserId;
      delete loanData.application_number;
      loanData.application_status = 'submitted';
      loanData.processing_fee_percent = 6;
      loanData.interest_rate_per_day = 1.0;
      loanData.created_at = new Date();
      loanData.submitted_at = new Date();
      loanData.application_completed_at = new Date();

      if (loanData.principal_amount && loanData.tenure_days) {
        const details = calculateLoanDetails(loanData.principal_amount, loanData.tenure_days, 1.0, 6);

        // Map details to DB columns
        Object.assign(loanData, {
          principal_amount: details.principal,
          tenure_days: details.tenureDays,
          interest_rate_per_day: details.interestRatePerDay,
          interest_amount: details.interestAmount,
          processing_fee_percent: details.processingFeePercent,
          processing_fee_amount: details.processingFee,
          total_payable: details.totalPayable,
          disbursement_amount: details.disbursalAmount,
          due_date: details.dueDate
        });
      }

      const result = await db.insert(TABLES.LOAN_APPLICATIONS, loanData);
      resultId = result.insertId;
      await assignLeadIds(targetUserId, resultId).catch((e) => console.error('[LeadID] assisted create:', e.message));
      assignCreditManagerOnSubmit(resultId, adminId).catch((e) => console.error('[CreditAssign] assisted create:', e.message));
    }

    await logAdminActivity(
      adminId,
      applicationId ? 'UPDATE_ASSISTED_APPLICATION' : 'SUBMIT_ASSISTED_APPLICATION',
      TABLES.LOAN_APPLICATIONS,
      resultId,
      targetUserId,
      null,
      loanData
    );

    // ✅ Automatic Unlocking on Submission
    await this.unlockApplication(resultId, adminId).catch(e => {
      console.error('[AutoUnlock] Failed to unlock application after submission:', e.message);
    });

    return { applicationId: resultId };
  },
};
