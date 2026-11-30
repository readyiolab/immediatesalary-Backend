const {
  db, moment, TABLES, APPLICATION_STATUS, logAdminActivity, logAdminActivityBatch,
  calculateLoanDetails, formatPagination, ledgerService, rabbitmqService, eventService,
  sendDisbursementEmail, sendLoanDisbursedEmail, maskMobile, maskPAN, maskAccountNumber,
  MESSAGE_TYPES, queryLib,
} = require('../shared/shared');
const {
  crypto, path, productService, redis, enrichSelfieRecord, enrichKycRecord, enrichMediaField,
  resolveDisplayUrl,
  normalizeEmail, assertPersonalEmailAvailableForUser, resolveApplicationRef, clearCache,
  assignLeadIds, assignLoanAccountNumber, shouldIssueLoanAccount, publicLoanRef, autoAssignCreditManagers,
  assignCreditManager, assignCreditManagerOnSubmit, canFillApplication, s3Service, validateUploadFile,
  repeatCustomerExists, REPEAT_CUSTOMER_EXISTS, REPEAT_CUSTOMER_FILTER_EXISTS, REPEAT_FILTER_HINT,
  ADMIN_DOC_COLUMNS, ADMIN_LOAN_APP_COLUMNS,
} = require('../shared/loanShared');
const {
  APP_DETAIL_L1, APP_DETAIL_TTL_MS, APP_DETAIL_REDIS_TTL_SEC,
  STATUS_COUNTS_L1, STATUS_COUNTS_TTL_MS,
  ROLE_VIEW_STATUSES_L1, ROLE_VIEW_STATUSES_TTL_MS,
  ROLE_CODES_L1, ROLE_CODES_TTL_MS,
  appDetailCacheKey, clearApplicationDetailCache,
} = require('./applicationCache');
const {
  withRolePipelineStatuses,
  CREDIT_MANAGER_SHARED_STATUSES,
} = require('../../../../config/roleQueueStatuses');
const { isOperatorAdmin, normalizeRoleCode } = require('../../../../utils/auth/adminRequestContext');

const CREDIT_MANAGER_SHARED_STATUS_SET = new Set(CREDIT_MANAGER_SHARED_STATUSES);

/**
 * List search as a single predicate on `la`: `la.id IN (<UNION of single-column lookups>)`.
 *
 * The old form was one OR across la / u / up with RIGHT(REPLACE(...)) and CAST(la.id AS CHAR)
 * wrapped around columns, so no index applied — MySQL walked la by created_at, joined u/up per
 * row and tested the OR (and the COUNT did that for every row in scope). Here every UNION arm is
 * an `=` or prefix `LIKE` on one indexed column; the derived set is materialised once and the
 * outer query only touches matched applications. Customer names are searched case-insensitively
 * by substring, including partial first, middle, and last names.
 *
 * Mobile matching relies on the indexed `mobile_last10` generated columns (migration 149), which
 * hold exactly RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(mobile,''),'+',''),'-',''),' ',''),10).
 */
function buildListSearchFilter(rawTerm) {
  const term = String(rawTerm || '').trim();
  if (!term) return null;
  const upper = term.toUpperCase();
  const digits = term.replace(/\D/g, '');
  // CAST(la.id AS CHAR) can only match an all-digit term with no leading zero
  const idLike = /^[1-9]\d*$/.test(term);
  const LA = TABLES.LOAN_APPLICATIONS;
  const U = TABLES.USERS;
  const UP = TABLES.USER_PROFILES;
  const RD = TABLES.REFERENCE_DETAILS;

  const appArms = [];
  const appParams = [];
  const userArms = [];
  const userParams = [];
  const app = (where, ...params) => {
    appArms.push(`SELECT id AS sid FROM ${LA} WHERE ${where}`);
    appParams.push(...params);
  };
  const user = (sql, ...params) => {
    userArms.push(sql);
    userParams.push(...params);
  };

  if (/^[A-Za-z0-9_-]{6,}$/.test(term) && digits.length < 10) {
    // `lead_id = X` is implied by `lead_id LIKE 'X%'`, same for loan_account_number
    app('lead_id LIKE ?', `${upper}%`);
    app('loan_account_number LIKE ?', `${upper}%`);
    if (idLike) app('id = ?', Number(term));
    user(`SELECT id AS uid FROM ${U} WHERE customer_code = ?`, upper);
    user(`SELECT user_id AS uid FROM ${UP} WHERE pancard = ?`, upper);
  } else if (digits.length >= 10) {
    const last10 = digits.slice(-10);
    app('lead_id = ?', upper);
    app('loan_account_number = ?', upper);
    if (idLike) app('id = ?', Number(term));
    user(`SELECT id AS uid FROM ${U} WHERE mobile_last10 = ?`, last10);
    user(`SELECT user_id AS uid FROM ${UP} WHERE mobile_last10 = ?`, last10);
    // Alternate mobile on profile (same customer’s apps via user_id join below)
    user(`SELECT user_id AS uid FROM ${UP} WHERE alternate_mobile_last10 = ?`, last10);
    // Reference mobile → application id (when loan_application_id is set)
    appArms.push(
      `SELECT loan_application_id AS sid FROM ${RD} WHERE reference_mobile_last10 = ? AND loan_application_id IS NOT NULL`
    );
    appParams.push(last10);
    // Reference mobile stored on user without app id → all apps for that user
    appArms.push(
      `SELECT la_r.id AS sid FROM ${LA} la_r INNER JOIN ${RD} rd ON rd.user_id = la_r.user_id WHERE rd.reference_mobile_last10 = ?`
    );
    appParams.push(last10);
  } else {
    app('lead_id LIKE ?', `${upper}%`);
    app('loan_account_number LIKE ?', `${upper}%`);
    // LIKE wildcards in the term can still match an id, so only rule out terms with other characters
    if (/^[1-9%_][0-9%_]*$/.test(term)) app('CAST(id AS CHAR) LIKE ?', `${term}%`);
    user(`SELECT id AS uid FROM ${U} WHERE customer_code LIKE ?`, `${upper}%`);
    user(`SELECT id AS uid FROM ${U} WHERE mobile LIKE ?`, `${term}%`);
    user(`SELECT id AS uid FROM ${U} WHERE email LIKE ?`, `${term}%`);
    user(`SELECT user_id AS uid FROM ${UP} WHERE mobile LIKE ?`, `${term}%`);
    user(`SELECT user_id AS uid FROM ${UP} WHERE pancard LIKE ?`, `${upper}%`);
  }

  // LOWER makes matching independent of the column's database collation; the leading
  // wildcard allows partial matches inside first, middle, and last names.
  if (/[A-Za-z]/.test(term)) {
    user(`SELECT user_id AS uid FROM ${UP} WHERE LOWER(full_name) LIKE LOWER(?)`, `%${term}%`);
  }

  const arms = [...appArms];
  if (userArms.length) {
    arms.push(
      `SELECT la_s.id AS sid FROM ${LA} la_s JOIN (${userArms.join(' UNION ')}) mu ON la_s.user_id = mu.uid`
    );
  }
  return {
    field: 'search',
    customWhere: `la.id IN (SELECT ms.sid FROM (${arms.join(' UNION ')}) ms)`,
    params: [...appParams, ...userParams],
  };
}

/**
 * For a 10-digit mobile search, label each row as primary / alternate / reference
 * so staff see why the case appeared. Primary wins when it also matches.
 */
async function annotateMobileSearchMatchVia(applications, searchTerm) {
  const digits = String(searchTerm || '').replace(/\D/g, '');
  if (digits.length < 10 || !applications?.length) return applications;
  const last10 = digits.slice(-10);
  const appIds = applications.map((a) => Number(a.id)).filter((id) => Number.isFinite(id) && id > 0);
  const userIds = [
    ...new Set(
      applications.map((a) => Number(a.user_id)).filter((id) => Number.isFinite(id) && id > 0)
    ),
  ];
  if (!appIds.length) return applications;

  const userPlaceholders = userIds.map(() => '?').join(',');
  const appPlaceholders = appIds.map(() => '?').join(',');

  const [primaryRows, altRows, refByApp, refByUser] = await Promise.all([
    userIds.length
      ? db.queryAll(
          `SELECT u.id AS user_id
           FROM ${TABLES.USERS} u
           WHERE u.id IN (${userPlaceholders}) AND u.mobile_last10 = ?
           UNION
           SELECT up.user_id
           FROM ${TABLES.USER_PROFILES} up
           WHERE up.user_id IN (${userPlaceholders}) AND up.mobile_last10 = ?`,
          [...userIds, last10, ...userIds, last10]
        )
      : Promise.resolve([]),
    userIds.length
      ? db.queryAll(
          `SELECT user_id FROM ${TABLES.USER_PROFILES}
           WHERE user_id IN (${userPlaceholders}) AND alternate_mobile_last10 = ?`,
          [...userIds, last10]
        )
      : Promise.resolve([]),
    db.queryAll(
      `SELECT loan_application_id AS application_id
       FROM ${TABLES.REFERENCE_DETAILS}
       WHERE reference_mobile_last10 = ?
         AND loan_application_id IN (${appPlaceholders})`,
      [last10, ...appIds]
    ),
    userIds.length
      ? db.queryAll(
          `SELECT user_id FROM ${TABLES.REFERENCE_DETAILS}
           WHERE reference_mobile_last10 = ?
             AND user_id IN (${userPlaceholders})`,
          [last10, ...userIds]
        )
      : Promise.resolve([]),
  ]);

  const primaryUsers = new Set((primaryRows || []).map((r) => Number(r.user_id)));
  const altUsers = new Set((altRows || []).map((r) => Number(r.user_id)));
  const refApps = new Set((refByApp || []).map((r) => Number(r.application_id)));
  const refUsers = new Set((refByUser || []).map((r) => Number(r.user_id)));

  return applications.map((app) => {
    const uid = Number(app.user_id);
    const aid = Number(app.id);
    let searchMatchVia = null;
    if (primaryUsers.has(uid)) searchMatchVia = 'primary';
    else if (refApps.has(aid) || refUsers.has(uid)) searchMatchVia = 'reference';
    else if (altUsers.has(uid)) searchMatchVia = 'alternate';
    return searchMatchVia ? { ...app, searchMatchVia } : app;
  });
}

const FAILED_COUNT_STATUSES = ['rejected', 'offer_rejected', 'video_declaration_rejected'];

/**
 * Rows are `{ status, count, mandate_failed }` from a GROUP BY application_status.
 * `all` and `failed` are taken from the raw rows, before offer_rejected is folded into rejected.
 */
function statusCountsFromRows(rows, draftCount = null) {
  const counts = {};
  let all = 0;
  let failed = 0;
  (rows || []).forEach((row) => {
    const count = Number(row.count) || 0;
    counts[row.status] = count;
    all += count;
    failed += FAILED_COUNT_STATUSES.includes(row.status) ? count : Number(row.mandate_failed) || 0;
  });
  if (draftCount != null) {
    counts.draft = Number(draftCount) || 0;
    all += counts.draft;
  }
  counts.all = all;
  counts.failed = failed;
  if (counts.offer_rejected) {
    counts.rejected = (counts.rejected || 0) + counts.offer_rejected;
  }
  return counts;
}

module.exports = {
  async getAllLoanApplications(filters) {
    const { page = 1, limit = 20, status, search, sortBy = 'status_updated_at', sortOrder = 'DESC', roleId, assigned_to, city, credit_assigned_to, underwriter_assigned_to, ops_assigned_to } = filters;
    const dateFrom = String(filters.date_from || filters.dateFrom || '').trim();
    const dateTo = String(filters.date_to || filters.dateTo || '').trim();
    const stateFilter = String(filters.state || '').trim();

    let allowedStatusList = null;
    if (roleId) {
      const roleKey = String(roleId);
      const now = Date.now();
      const roleHit = ROLE_VIEW_STATUSES_L1.get(roleKey);
      if (roleHit && now - roleHit.ts < ROLE_VIEW_STATUSES_TTL_MS) {
        allowedStatusList = roleHit.data;
      } else {
        const allowedStatuses = await db.queryAll(`
          SELECT status_code FROM tbl_role_status_access 
          WHERE role_id = ? AND can_view = 1
        `, [roleId]);
        allowedStatusList = (allowedStatuses || []).map(s => s.status_code);
        ROLE_VIEW_STATUSES_L1.set(roleKey, { data: allowedStatusList, ts: now });
      }
      allowedStatusList = withRolePipelineStatuses(filters.roleCode, allowedStatusList);
      // Shared closed/rejected/disbursed are already merged in withRolePipelineStatuses for CMs.
      if (allowedStatusList.length === 0) {
        return { applications: [], pagination: formatPagination(page, limit, 0) };
      }
    }

    const repeatFlag =
      filters.is_repeat_customer === '1' ||
      filters.is_repeat_customer === 'true' ||
      filters.repeat === '1' ||
      filters.repeat === 'true';

    // Six correlated COUNTs per row (120 lookups on a 20-row page).
    //
    // These used to be gated on `includeCounts`, which the admin list sends on every
    // load — but it sends it for the status-tab totals the controller adds, not for
    // these. Nothing reads kyc_count/selfie_count/bank_count/salary_count/
    // residence_count/video_count, so the page paid for them and discarded them.
    // Separate flag keeps the capability without charging the default path for it.
    const includeDocCountsFlag =
      filters.includeDocCounts === 'true' || filters.includeDocCounts === true;
    const extraCounts = includeDocCountsFlag ? `
        (SELECT COUNT(*) FROM tbl_ekyc_verifications WHERE user_id = la.user_id) as kyc_count,
        (SELECT COUNT(*) FROM tbl_selfie_uploads WHERE user_id = la.user_id) as selfie_count,
        (SELECT COUNT(*) FROM tbl_bank_statements WHERE loan_application_id = la.id) as bank_count,
        (SELECT COUNT(*) FROM tbl_salary_slips WHERE loan_application_id = la.id) as salary_count,
        (SELECT COUNT(*) FROM tbl_residence_proofs WHERE loan_application_id = la.id) as residence_count,
        (SELECT COUNT(*) FROM tbl_video_declarations WHERE loan_application_id = la.id) as video_count,
    ` : '';

    const baseQuery = `
      SELECT ${repeatFlag ? REPEAT_FILTER_HINT : ''}
        la.id, la.lead_id, la.lead_seq, la.loan_account_number, la.principal_amount, la.approved_amount, la.tenure_days,
        la.purpose, la.application_status, la.status_updated_at, la.mandate_status, la.created_at, la.submitted_at, la.disbursed_at, la.admin_remarks, la.user_id,
        la.assigned_to, la.assigned_at, la.credit_assigned_to, la.credit_assigned_at,
        la.underwriter_assigned_to, la.underwriter_assigned_at, la.ops_assigned_to, la.ops_assigned_at,
        la.locked_by, la.locked_at, la.assisted_token, la.last_call_at, la.last_call_status,
        la.application_type,
        u.mobile, u.email, u.customer_code, u.acquired_by_admin_id,
        u.utm_source, u.utm_medium, u.utm_campaign, u.utm_content,
        up.full_name, up.pancard, up.personal_email, up.mobile as profile_mobile,
        up.city, up.state, up.pincode, up.net_monthly_income,
        adm.full_name as assigned_admin_name,
        cm.full_name as credit_admin_name,
        src_cm.full_name as sourced_by_admin_name,
        CASE
          WHEN LOWER(COALESCE(u.utm_source, '')) = 'referral'
           AND LOWER(COALESCE(u.utm_medium, '')) = 'employee'
           AND COALESCE(u.utm_campaign, '') <> ''
          THEN COALESCE(NULLIF(erl.display_name, ''), NULLIF(u.utm_content, ''), u.utm_campaign)
          ELSE NULL
        END AS sourced_by_referral_name,
        uw.full_name as underwriter_name,
        ops.full_name as ops_admin_name,
        locker.full_name as locked_admin_name,
        ${extraCounts}
        ${REPEAT_CUSTOMER_EXISTS} as is_repeat_customer
      FROM ${TABLES.LOAN_APPLICATIONS} la
      STRAIGHT_JOIN ${TABLES.USERS} u ON la.user_id = u.id
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
      LEFT JOIN ${TABLES.ADMINS} adm ON la.assigned_to = adm.id
      LEFT JOIN ${TABLES.ADMINS} cm ON la.credit_assigned_to = cm.id
      LEFT JOIN ${TABLES.ADMINS} src_cm ON u.acquired_by_admin_id = src_cm.id
      LEFT JOIN ${TABLES.EMPLOYEE_REFERRAL_LINKS} erl
        ON erl.campaign_slug = u.utm_campaign
       AND LOWER(COALESCE(u.utm_source, '')) = 'referral'
       AND LOWER(COALESCE(u.utm_medium, '')) = 'employee'
      LEFT JOIN ${TABLES.ADMINS} uw ON la.underwriter_assigned_to = uw.id
      LEFT JOIN ${TABLES.ADMINS} ops ON la.ops_assigned_to = ops.id
      LEFT JOIN ${TABLES.ADMINS} locker ON la.locked_by = locker.id
    `;

    // Count path: only the joins a WHERE predicate can reference. Search is a predicate on
    // la.id alone, so only city/state reach into u/up.
    // Dropping the users INNER JOIN otherwise is safe — la.user_id is NOT NULL with
    // FK fk_loan_user, so the join can never eliminate a row.
    const countFrom = (city || stateFilter)
      ? `
      FROM ${TABLES.LOAN_APPLICATIONS} la
      JOIN ${TABLES.USERS} u ON la.user_id = u.id
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
    `
      : `FROM ${TABLES.LOAN_APPLICATIONS} la`;

    const filterConfigs = [];

    // Optimize status filtering:
    // If a specific status filter is provided, validate it against allowedStatusList and apply
    // ONLY the specific condition (or empty result if unauthorized). Do NOT inject both the
    // 15-item allowedStatusList IN clause and the specific status equality condition, as MySQL
    // fails to use composite index ordering when an IN list is present on the same column.
    const isAllStatus = !status || status === 'all';

    if (isAllStatus) {
      if (allowedStatusList) {
        filterConfigs.push({ field: 'la.application_status', operator: 'IN', value: allowedStatusList });
      }
    } else if (status === 'failed') {
      // e-Mandate failure lives on mandate_status, so this can't be a plain application_status list
      let failedStatuses = ['rejected', 'offer_rejected', 'video_declaration_rejected'];
      if (allowedStatusList) {
        const allowedSet = new Set(allowedStatusList);
        failedStatuses = failedStatuses.filter((s) => allowedSet.has(s));
      }
      const parts = [];
      const failedParams = [];
      if (failedStatuses.length > 0) {
        parts.push(`la.application_status IN (${failedStatuses.map(() => '?').join(',')})`);
        failedParams.push(...failedStatuses);
      }
      if (allowedStatusList) {
        parts.push(
          `(la.mandate_status = 'failed' AND la.application_status IN (${allowedStatusList.map(() => '?').join(',')}))`
        );
        failedParams.push(...allowedStatusList);
      } else {
        parts.push(`la.mandate_status = 'failed'`);
      }
      filterConfigs.push({
        field: 'failed',
        customWhere: `(${parts.join(' OR ')})`,
        params: failedParams,
      });
    } else {
      let targetStatuses = [];
      if (status === 'rejected') {
        targetStatuses = ['rejected', 'offer_rejected'];
      } else if (status === 'incomplete') {
        targetStatuses = [APPLICATION_STATUS.DRAFT, APPLICATION_STATUS.PENDING_ELIGIBILITY];
      } else if (status === 'emandate') {
        targetStatuses = ['mandate_pending', 'esign_completed'];
      } else if (String(status).includes(',')) {
        targetStatuses = String(status)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      } else {
        targetStatuses = [String(status).trim()];
      }

      if (allowedStatusList) {
        const allowedSet = new Set(allowedStatusList);
        targetStatuses = targetStatuses.filter((s) => allowedSet.has(s));
        if (targetStatuses.length === 0) {
          return { applications: [], pagination: formatPagination(page, limit, 0) };
        }
      }

      if (targetStatuses.length === 1) {
        filterConfigs.push({ field: 'la.application_status', operator: '=', value: targetStatuses[0] });
      } else if (targetStatuses.length > 1) {
        filterConfigs.push({ field: 'la.application_status', operator: 'IN', value: targetStatuses });
      }

      // eMandate tab = pending registration only; failed mandates belong under Rejected
      if (status === 'emandate' && targetStatuses.length > 0) {
        filterConfigs.push({
          field: 'emandate_not_failed',
          customWhere: "(la.mandate_status IS NULL OR la.mandate_status = '' OR la.mandate_status <> 'failed')",
        });
      }
    }

    if (assigned_to) {
      filterConfigs.push({ field: 'la.assigned_to', operator: '=', value: assigned_to });
    }

    if (credit_assigned_to) {
      // Only include drafts when viewing all statuses without a specific status filter.
      // When filtering by a specific status tab (submitted, under_review, etc.), keep strict
      // equality so MySQL uses the composite index idx_loan_credit_assigned / idx_la_cm_status_created.
      // include_closed_credit_cases also shares rejected/disbursed team-wide (read-only).
      if (filters.include_unassigned_drafts && (!status || status === 'all')) {
        const visibleUnassignedStatuses = filters.include_closed_credit_cases
          ? ['draft', ...CREDIT_MANAGER_SHARED_STATUSES]
          : ['draft'];
        filterConfigs.push({
          field: 'credit_scope',
          customWhere: `(la.credit_assigned_to = ? OR la.application_status IN (${visibleUnassignedStatuses.map(() => '?').join(',')}))`,
          params: [credit_assigned_to, ...visibleUnassignedStatuses],
        });
      } else if (filters.include_closed_credit_cases) {
        filterConfigs.push({
          field: 'credit_scope',
          customWhere: `(la.credit_assigned_to = ? OR la.application_status IN (${CREDIT_MANAGER_SHARED_STATUSES.map(() => '?').join(',')}))`,
          params: [credit_assigned_to, ...CREDIT_MANAGER_SHARED_STATUSES],
        });
      } else {
        filterConfigs.push({ field: 'la.credit_assigned_to', operator: '=', value: credit_assigned_to });
      }
    }

    if (underwriter_assigned_to) {
      filterConfigs.push({ field: 'la.underwriter_assigned_to', operator: '=', value: underwriter_assigned_to });
    }

    if (ops_assigned_to) {
      filterConfigs.push({ field: 'la.ops_assigned_to', operator: '=', value: ops_assigned_to });
    }

    if (city) {
      filterConfigs.push({ field: 'up.city', operator: '=', value: city });
    }

    if (stateFilter) {
      filterConfigs.push({ field: 'up.state', operator: '=', value: stateFilter });
    }

    // Half-open range on the bare column (same days as DATE(la.created_at) BETWEEN) so idx_created_at applies
    if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
      filterConfigs.push({
        field: 'date_from',
        customWhere: 'la.created_at >= ?',
        params: [`${dateFrom} 00:00:00`],
      });
    }

    if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
      filterConfigs.push({
        field: 'date_to',
        customWhere: 'la.created_at < DATE_ADD(?, INTERVAL 1 DAY)',
        params: [dateTo],
      });
    }

    if (repeatFlag) {
      filterConfigs.push({
        field: 'repeat',
        customWhere: REPEAT_CUSTOMER_FILTER_EXISTS,
      });
    }

    const creditBucket = String(filters.credit_bucket || filters.bucket || '').trim().toLowerCase();
    if (creditBucket && ['fresh', 'repeat', 'sanctional'].includes(creditBucket)) {
      filterConfigs.push({ field: 'la.credit_bucket', operator: '=', value: creditBucket });
    }

    const disbursalFilter = String(filters.disbursal || '').trim().toLowerCase();
    let effectiveSortBy = sortBy;
    let effectiveSortOrder = sortOrder;
    if (disbursalFilter === 'latest') {
      filterConfigs.push({
        field: 'disbursal',
        customWhere: 'la.disbursed_at IS NOT NULL',
      });
      // Newest disbursal first for this list view, unless the table header asked for a disbursal sort
      if (sortBy !== 'disbursed_at') {
        effectiveSortBy = 'disbursed_at';
        effectiveSortOrder = 'DESC';
      }
    }
    // DESC already puts NULLs last; ASC would list every not-yet-disbursed case first
    const disbursalAsc = effectiveSortBy === 'disbursed_at' && String(effectiveSortOrder).toUpperCase() === 'ASC';

    const searchFilter = search ? buildListSearchFilter(search) : null;
    if (searchFilter) filterConfigs.push(searchFilter);

    const { data: applications, pagination } = await queryLib.executePaginatedQuery({
      baseQuery,
      filters: filters,
      filterConfigs,
      page,
      limit,
      sortBy: effectiveSortBy,
      sortOrder: effectiveSortOrder,
      countFrom,
      allowedSortFields: ['id', 'created_at', 'application_status', 'status_updated_at', 'submitted_at', 'principal_amount', 'disbursed_at'],
      tableAliases: {
        'id': 'la.id',
        'created_at': 'la.created_at',
        'status_updated_at': 'la.status_updated_at',
        'application_status': 'la.application_status',
        'submitted_at': 'la.submitted_at',
        'principal_amount': 'la.principal_amount',
        'disbursed_at': disbursalAsc ? 'la.disbursed_at IS NULL, la.disbursed_at' : 'la.disbursed_at',
      }
    });

    let mapped = applications.map((app) => ({
      ...app,
      mobile: maskMobile(app.mobile || app.profile_mobile),
      pancard: app.pancard ? maskPAN(app.pancard) : null,
      // Prioritize call log role if a call remark is present, otherwise use activity log role (for status updates)
      last_action_by_role: app.last_remark ? (app.last_call_role || 'Telecaller') : 'Admin',
    }));
    if (search) {
      mapped = await annotateMobileSearchMatchVia(mapped, search);
    }
    return {
      applications: mapped,
      pagination,
    };
  },

  async resolveApplicationRef(ref) {
    return resolveApplicationRef(ref);
  },

  /**
   * Parse include flags from query string or options object.
   * Default: credit ON. Repayments only when explicitly requested (Payments tab).
   */
  _parseDetailIncludes(include) {
    if (include && typeof include === 'object' && !Array.isArray(include)) {
      return {
        credit: include.credit !== false,
        repayments: include.repayments === true,
      };
    }
    const raw = String(include || 'credit').trim();
    if (!raw || raw === 'core') {
      return { credit: false, repayments: false };
    }
    const parts = new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
    if (parts.has('all')) return { credit: true, repayments: true };
    return {
      credit: parts.has('credit') || (!parts.has('repayments') && parts.size === 0),
      repayments: parts.has('repayments'),
    };
  },

  /**
   * Resolve application ref without a second DB hit when the route param
   * middleware already normalized to a numeric id.
   */
  _resolveDetailApplicationId(applicationRef) {
    const raw = String(applicationRef || '').trim();
    if (/^\d+$/.test(raw)) return Number(raw);
    return resolveApplicationRef(raw);
  },

  async getLoanApplicationDetails(applicationRef, options = {}) {
    const include = this._parseDetailIncludes(options.include);
    const applicationId = await this._resolveDetailApplicationId(applicationRef);
    const cacheKey = appDetailCacheKey(applicationId);
    const now = Date.now();

    let core = null;
    const l1Hit = APP_DETAIL_L1.get(cacheKey);
    if (l1Hit && now - l1Hit.ts < APP_DETAIL_TTL_MS) {
      core = l1Hit.data;
    } else {
      try {
        const redisHit = await redis.get(cacheKey);
        if (redisHit) {
          APP_DETAIL_L1.set(cacheKey, { data: redisHit, ts: now });
          core = redisHit;
        }
      } catch {
        // Redis optional — continue to DB
      }
    }

    if (!core) {
      core = await this._loadLoanApplicationDetails(applicationId);
      APP_DETAIL_L1.set(cacheKey, { data: core, ts: now });
      redis.set(cacheKey, core, { ex: APP_DETAIL_REDIS_TTL_SEC }).catch(() => { });
    }

    // Attach volatile slices outside the core cache (parallel).
    const wantCredit = include.credit !== false;
    const wantRepayments = include.repayments === true;
    const appRef =
      core?.application?.lead_id ||
      core?.application?.loan_account_number ||
      null;

    const [latestCreditDecision, repayments] = await Promise.all([
      wantCredit
        ? (async () => {
          try {
            const creditDecisionService = require('../../../credit-decision/services/creditDecisionService');
            return await creditDecisionService.getLatestCreditRunForRef(applicationId, {
              applicationNumber: appRef,
              view: 'summary',
            });
          } catch (err) {
            if (err?.code !== 'ER_NO_SUCH_TABLE') {
              console.warn(`[getLoanApplicationDetails] credit embed failed for ${applicationId}:`, err.message);
            }
            return null;
          }
        })()
        : Promise.resolve(undefined),
      wantRepayments
        ? this._loadEmbeddedRepayments(applicationId, core).catch((err) => {
          console.warn(`[getLoanApplicationDetails] repayments embed failed for ${applicationId}:`, err.message);
          return null;
        })
        : Promise.resolve(undefined),
    ]);

    const payload = { ...core };
    if (wantCredit) payload.latestCreditDecision = latestCreditDecision ?? null;
    if (wantRepayments) payload.repayments = repayments ?? null;
    return payload;
  },

  async _loadEmbeddedRepayments(applicationId, core) {
    const moment = require('moment');
    const { PENAL_INTEREST_RATE } = require('../../../../config/constants');
    const loan = core?.application;
    if (!loan) return null;

    const repayments = await db.selectAll(
      'tbl_repayments',
      'id, emi_number, amount, due_date, status, penalty_component, transaction_id, payment_date, paid_at, utr_number, screenshot_path, rejection_reason, verified_at, verified_by',
      'loan_application_id = ?',
      [applicationId],
      'ORDER BY emi_number ASC'
    );

    const companyInfo = {
      accountName: process.env.COMPANY_ACCOUNT_NAME || 'LENDIGO MICROCARE FOUNDATION',
      upiId: process.env.COMPANY_UPI_ID || 'akmef70147219@barodampay',
    };

    const mapOne = (r) => {
      let status = r.status;
      if (status === 'pending' && r.due_date && moment(r.due_date).isBefore(moment(), 'day')) {
        status = 'overdue';
      }
      const storedPenalty = parseFloat(r.penalty_component || 0);
      let realtimePenalty = 0;
      if (status === 'overdue' && r.due_date) {
        const daysOverdue = moment().startOf('day').diff(moment(r.due_date).startOf('day'), 'days');
        realtimePenalty = Math.round(parseFloat(r.amount) * PENAL_INTEREST_RATE * daysOverdue * 1000) / 1000;
      }
      const penalty = Math.max(storedPenalty, realtimePenalty);
      const originalAmount = parseFloat(r.amount);
      const totalAmount = originalAmount + penalty;
      const upiReference = r.transaction_id || `LNREP${r.id}`;
      let upiString = '';
      if (companyInfo.upiId && status !== 'paid') {
        const params = new URLSearchParams({
          pa: companyInfo.upiId,
          pn: companyInfo.accountName || 'LENDIGO MICROCARE FOUNDATION',
          tr: upiReference,
          tn: `EMI ${r.emi_number} - ${publicLoanRef(loan) || loan.id}`,
          am: totalAmount.toFixed(3),
          cu: 'INR',
        }).toString();
        upiString = `upi://pay?${params}`;
      }
      return {
        id: r.id,
        emiNumber: r.emi_number,
        amount: totalAmount,
        originalAmount,
        penaltyAmount: penalty,
        isOverdue: status === 'overdue',
        daysOverdue: status === 'overdue' ? moment().startOf('day').diff(moment(r.due_date).startOf('day'), 'days') : 0,
        dueDate: r.due_date,
        status,
        paidAt: r.payment_date || r.paid_at,
        utrNumber: r.utr_number,
        screenshotPath: r.screenshot_path,
        rejectionReason: r.rejection_reason,
        verifiedAt: r.verified_at,
        verifiedBy: r.verified_by,
        upiString,
        upiReference,
      };
    };

    const emis = (repayments || []).map(mapOne);
    const totalAmount = emis.reduce((sum, r) => sum + parseFloat(r.amount), 0);
    const paidAmount = emis.filter((r) => r.status === 'paid').reduce((sum, r) => sum + parseFloat(r.amount), 0);
    const underReviewAmount = emis
      .filter((r) => r.status === 'under_review')
      .reduce((sum, r) => sum + parseFloat(r.amount), 0);

    let partPayments = [];
    try {
      const partPaymentService = require('../../../loan/services/repayment/partPaymentService');
      partPayments = await partPaymentService.getPartPayments(applicationId);
    } catch (err) {
      console.warn(`[getLoanApplicationDetails] part payments embed failed for ${applicationId}:`, err.message);
    }

    let loanStatus = 'Active';
    if (emis.some((r) => r.status === 'overdue')) loanStatus = 'Overdue';
    else if (Math.abs(paidAmount - totalAmount) < 1e-6 && emis.length) loanStatus = 'Paid';

    return {
      loanId: loan.id,
      applicationNumber: publicLoanRef(loan),
      leadId: loan.lead_id || null,
      loanAccountNumber: loan.loan_account_number || null,
      applicationStatus: loan.application_status,
      approvedAmount: loan.approved_amount,
      principalAmount: loan.principal_amount,
      loanStatus,
      totalAmount,
      paidAmount,
      underReviewAmount,
      pendingAmount: totalAmount - paidAmount,
      isBullet: emis.length === 1,
      emis,
      partPayments: partPayments || [],
      prepayment: null,
      customer: {
        fullName: core.profile?.full_name || null,
        mobile: core.profile?.mobile || loan.mobile || null,
        email: null,
      },
    };
  },

  async getUnmaskedPan(applicationId, adminId, ipAddress = null) {
    if (!applicationId) throw new Error('Application ID is required');
    const query = `
      SELECT up.id as profile_id, up.user_id, up.pancard, up.pancard_verified,
             u.customer_code
      FROM ${TABLES.LOAN_APPLICATIONS} la
      JOIN ${TABLES.USERS} u ON la.user_id = u.id
      JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
      WHERE la.id = ?
      LIMIT 1
    `;
    const row = await db.query(query, [applicationId]);
    if (!row) {
      throw new Error('Application or profile not found');
    }

    if (adminId) {
      await logAdminActivity(
        adminId,
        'VIEW_UNMASKED_PAN',
        TABLES.USER_PROFILES,
        row.profile_id,
        row.user_id,
        null,
        { action: 'VIEW_UNMASKED_PAN', customer_code: row.customer_code },
        ipAddress
      ).catch((err) => console.error('[Audit:Error] VIEW_UNMASKED_PAN audit log failed:', err.message));
    }

    return {
      pancard: row.pancard ? String(row.pancard).toUpperCase() : null,
      pancard_masked: row.pancard ? maskPAN(String(row.pancard)) : null,
      pancard_verified: row.pancard_verified,
      user_id: row.user_id,
      customer_code: row.customer_code,
    };
  },

  async _loadLoanApplicationDetails(applicationId) {
    const query = `
      SELECT ${ADMIN_LOAN_APP_COLUMNS},
             la.esign_status, la.esign_request_id, 
             u.mobile as login_mobile, u.email, u.customer_code, u.reference_verification_status,
             up.id as profile_id, up.full_name as profile_full_name, up.mobile as profile_mobile,
             up.pancard as profile_pancard, up.pancard_verified as profile_pancard_verified,
             up.dob, up.gender, up.personal_email, up.personal_email_verified,
             up.employment_type, up.company_name, up.company_type, up.salary_mode,
             up.next_salary_date, up.net_monthly_income, up.pincode, up.city, up.state,
             up.current_address, up.office_address, up.address, up.alternate_mobile, up.profile_completion_percent, up.user_type,
             up.office_email, up.office_email_verified, up.residence_since_months,
             up.current_job_joining_date, up.total_work_experience_months,
             up.max_loan_amount as profile_max_loan_amount, up.max_tenure_days as profile_max_tenure_days,
             up.eligibility_status, up.eligibility_checked_at,
             ${require('../../../../config/loanTermsDefaults').loanTermsSelectSql()},
             ekyc.kyc_type, ekyc.verification_status as kyc_status, ekyc.aadhaar_name, ekyc.aadhaar_number_masked,
             ekyc.aadhaar_photo_url, ekyc.aadhaar_dob, ekyc.aadhaar_gender, ekyc.aadhaar_address,
             ekyc.verified_at as kyc_verified_at, ekyc.digio_request_id, ekyc.digilocker_code,
             dbd.bank_name as disbursal_bank_name, dbd.branch_name, dbd.account_holder_name, 
             dbd.account_number as disbursal_account_number, dbd.account_number_masked, 
             dbd.ifsc_code, dbd.account_type, dbd.upi_id, dbd.is_verified as bank_is_verified, 
             dbd.penny_drop_status, dbd.penny_drop_ref, dbd.penny_drop_remark, dbd.wf_customer_message,
             dbd.is_manual_verified,
             su.id as selfie_id, su.verification_status as selfie_status, su.selfie_url,
             su.face_match_score, su.face_match_status, su.liveness_check,
             su.latitude as selfie_latitude, su.longitude as selfie_longitude,
             su.wf_status as selfie_wf_status, su.wf_reason_code as selfie_wf_reason_code,
             su.wf_customer_message as selfie_wf_customer_message,
             vd.id as video_id, vd.status as video_status, vd.video_url, vd.reviewed_at as video_verified_at,
             vd.reviewed_by as video_reviewed_by,
             vrev.full_name as video_reviewed_by_name,
             vrole.role_name as video_reviewed_by_role,
             tele.full_name as assigned_admin_name,
             cm.full_name as credit_admin_name,
             locker.full_name as locked_admin_name,
             EXISTS (
                SELECT 1 FROM ${TABLES.LOAN_APPLICATIONS} a2 
                WHERE a2.user_id = la.user_id AND a2.application_status IN ('disbursed', 'closed') AND a2.created_at < la.created_at
                LIMIT 1
             ) as is_repeat_customer
      FROM ${TABLES.LOAN_APPLICATIONS} la
      JOIN ${TABLES.USERS} u ON la.user_id = u.id
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
      LEFT JOIN ${TABLES.EKYC_VERIFICATIONS} ekyc ON ekyc.id = (
        SELECT MAX(e2.id) FROM ${TABLES.EKYC_VERIFICATIONS} e2 WHERE e2.user_id = la.user_id
      )
      LEFT JOIN ${TABLES.DISBURSAL_BANK_DETAILS} dbd ON la.user_id = dbd.user_id AND dbd.is_primary = 1
      LEFT JOIN ${TABLES.SELFIE_UPLOADS} su ON su.id = (
        SELECT MAX(s2.id) FROM ${TABLES.SELFIE_UPLOADS} s2 WHERE s2.user_id = la.user_id
      )
      LEFT JOIN ${TABLES.VIDEO_DECLARATIONS} vd ON vd.id = (
        SELECT MAX(v2.id) FROM ${TABLES.VIDEO_DECLARATIONS} v2 WHERE v2.loan_application_id = la.id
      )
      LEFT JOIN ${TABLES.ADMINS} vrev ON vrev.id = vd.reviewed_by
      LEFT JOIN ${TABLES.ROLES} vrole ON vrole.id = vrev.role_id
      LEFT JOIN ${TABLES.ADMINS} tele ON tele.id = la.assigned_to
      LEFT JOIN ${TABLES.ADMINS} cm ON cm.id = la.credit_assigned_to
      LEFT JOIN ${TABLES.ADMINS} locker ON locker.id = la.locked_by
      WHERE la.id = ?
    `;

    const batch1 = await Promise.allSettled([
      db.query(query, [applicationId]),
      // Lean bootstrap: references stay (Overview). Heavy doc/journey arrays load via section APIs.
      db.queryAll(
        `SELECT ${ADMIN_DOC_COLUMNS.references} FROM ${TABLES.REFERENCE_DETAILS}
         WHERE loan_application_id = ?
            OR (
              loan_application_id IS NULL
              AND user_id = (SELECT user_id FROM ${TABLES.LOAN_APPLICATIONS} WHERE id = ?)
              AND NOT EXISTS (SELECT 1 FROM ${TABLES.REFERENCE_DETAILS} cur WHERE cur.loan_application_id = ?)
            )`,
        [applicationId, applicationId, applicationId]
      ).catch(() => []),
      db.query(
        `SELECT m.status as registration_mandate_status,
                m.mandate_request_id as mandate_id,
                m.access_key as mandate_access_key,
                m.customer_authentication_id as mandate_customer_auth_id,
                m.nach_txn_id as mandate_nach_txn_id,
                a.full_name AS initiated_by_name
         FROM ${TABLES.MANDATE_REGISTRATIONS} m
         LEFT JOIN ${TABLES.ADMINS} a ON a.id = m.initiated_by_admin_id
         WHERE m.loan_application_id = ?
         ORDER BY m.id DESC LIMIT 1`,
        [applicationId]
      ),
      db.query(`SELECT ${ADMIN_DOC_COLUMNS.breSummary} FROM ${TABLES.BRE_EVALUATIONS} WHERE loan_application_id = ? ORDER BY evaluated_at DESC LIMIT 1`, [applicationId]),
      // Load esign documents with signed URLs and actor details
      db.queryAll(
        `SELECT e.id, e.document_type, e.signed_document_url, e.esign_status, e.status,
                e.signed_at, e.created_at, e.loan_application_id,
                e.esign_provider, e.esign_request_id, e.esign_response, e.initiated_by_admin_id,
                a.full_name AS initiated_by_name
         FROM tbl_esign_documents e
         LEFT JOIN ${TABLES.ADMINS} a ON a.id = e.initiated_by_admin_id
         WHERE e.loan_application_id = ?
         ORDER BY e.id DESC
         LIMIT 8`,
        [applicationId]
      ).catch(() => []),
      db.query(
        `SELECT d.bank_reference_no, d.disbursal_date, d.disbursal_remark, d.punched_at,
                a.full_name AS punched_by_name
         FROM ${TABLES.DISBURSEMENTS} d
         LEFT JOIN ${TABLES.ADMINS} a ON a.id = d.punched_by
         WHERE d.loan_application_id = ?
         ORDER BY d.id DESC
         LIMIT 1`,
        [applicationId]
      ).catch(() => null),
    ]);

    const mainQuery = batch1[0];
    const appData = mainQuery.status === 'fulfilled' ? mainQuery.value : null;

    if (!appData) {
      if (mainQuery.status === 'rejected') {
        const errMsg = mainQuery.reason?.message || String(mainQuery.reason);
        console.error(`[getLoanApplicationDetails] SQL failed for app ${applicationId}:`, errMsg);
        throw new Error(errMsg.includes('Unknown column') ? `Database schema mismatch: ${errMsg}` : errMsg);
      }
      throw new Error('Application not found');
    }

    appData.mobile = appData.profile_mobile || appData.login_mobile;
    if (appData.due_date && !appData.repayment_date) {
      appData.repayment_date = appData.due_date;
    }

    const [
      referencesRaw, mandateResult, breSummary, esignStatusRows,
      disbursementPunchRow,
    ] = batch1.slice(1).map(r => r.status === 'fulfilled' ? r.value : null);

    const callLogService = require('./callLogService');
    const references = await callLogService.enrichReferencesWithRecordings(referencesRaw || []);

    // Heal loan-level failed when a registered registration (UMRN) still exists — stale failure race.
    try {
      const mandateService = require('../../../kyc/services/mandateService');
      const healed = await mandateService.reconcileRegisteredMandateDrift(applicationId);
      if (healed?.healed) {
        appData.mandate_status = healed.mandate_status;
        if (healed.application_status) appData.application_status = healed.application_status;
        if (healed.application_status) appData.customer_status = healed.application_status;
      }
    } catch (healErr) {
      console.warn(
        `[getLoanApplicationDetails] Mandate reconcile skipped for app ${applicationId}:`,
        healErr.message
      );
    }

    // Keep la.mandate_status — registration row uses registration_mandate_status so it does not overwrite.
    const laMandateStatus = appData.mandate_status;
    const mandateInitiatedByName = mandateResult?.initiated_by_name || null;
    if (mandateResult) {
      delete mandateResult.initiated_by_name;
      Object.assign(appData, mandateResult);
    }

    const reapplicationData = null; // Not loaded for admin detail view

    // fee_breakdown is lazy (bank section) — not selected on bootstrap
    delete appData.fee_breakdown;

    if (appData.employment_history && typeof appData.employment_history === 'string') {
      try { appData.employment_history = JSON.parse(appData.employment_history); } catch (e) { }
    }
    // uan_employment_history is parsed inside buildEmploymentFromUanRow

    // Map consolidated data back to the format expected by the frontend
    const profile = {
      id: appData.profile_id,
      user_id: appData.user_id,
      customer_code: appData.customer_code,
      reference_verification_status: appData.reference_verification_status,
      full_name: appData.profile_full_name,
      pancard_masked: appData.profile_pancard ? maskPAN(String(appData.profile_pancard)) : null,
      pancard_verified: appData.profile_pancard_verified,
      dob: appData.dob,
      gender: appData.gender,
      personal_email: appData.personal_email,
      personal_email_verified: appData.personal_email_verified,
      mobile: appData.profile_mobile,
      employment_type: appData.employment_type,
      company_name: appData.company_name,
      company_type: appData.company_type,
      salary_mode: appData.salary_mode,
      next_salary_date: appData.next_salary_date,
      net_monthly_income: appData.net_monthly_income,
      pincode: appData.pincode,
      city: appData.city,
      state: appData.state,
      current_address: appData.current_address,
      office_address: appData.office_address,
      address: appData.address,
      alternate_mobile: appData.alternate_mobile,
      profile_completion_percent: appData.profile_completion_percent,
      user_type: appData.user_type,
      office_email: appData.office_email,
      office_email_verified: appData.office_email_verified,
      residence_since_months: appData.residence_since_months,
      current_job_joining_date: appData.current_job_joining_date,
      total_work_experience_months: appData.total_work_experience_months,
      max_loan_amount: appData.profile_max_loan_amount,
      max_tenure_days: appData.profile_max_tenure_days,
      eligibility_status: appData.eligibility_status,
      eligibility_checked_at: appData.eligibility_checked_at
    };

    // UAN employment JSON loads with the KYC section, not on every case open.
    const employment = null;

    // Lean KYC for header/Overview — omit heavy photo URL (full payload via /kyc section)
    const kyc = enrichKycRecord({
      kyc_type: appData.kyc_type,
      verification_status: appData.kyc_status,
      aadhaar_name: appData.aadhaar_name,
      aadhaar_number_masked: appData.aadhaar_number_masked,
      aadhaar_photo_url: null,
      aadhaar_dob: appData.aadhaar_dob,
      aadhaar_gender: appData.aadhaar_gender,
      aadhaar_address: appData.aadhaar_address,
      verified_at: appData.kyc_verified_at,
      digio_request_id: appData.digio_request_id,
      digilocker_code: appData.digilocker_code
    });

    const selfie = enrichSelfieRecord(appData.selfie_id ? {
      id: appData.selfie_id,
      status: appData.selfie_status,
      verification_status: appData.selfie_status,
      selfie_url: appData.selfie_url,
      face_match_score: appData.face_match_score,
      face_match_status: appData.face_match_status,
      liveness_check: appData.liveness_check,
      latitude: appData.selfie_latitude,
      longitude: appData.selfie_longitude,
      wf_status: appData.selfie_wf_status,
      wf_reason_code: appData.selfie_wf_reason_code,
      wf_customer_message: appData.selfie_wf_customer_message
    } : null);

    // Bootstrap bank: flags + masked account only (full number via /bank section)
    const bankDetails = appData.disbursal_bank_name ? {
      bank_name: appData.disbursal_bank_name,
      branch_name: appData.branch_name,
      account_holder_name: appData.account_holder_name,
      account_number: null,
      account_number_masked:
        appData.account_number_masked ||
        maskAccountNumber(appData.disbursal_account_number),
      ifsc_code: appData.ifsc_code,
      account_type: appData.account_type,
      upi_id: appData.upi_id,
      is_verified: appData.bank_is_verified,
      is_manual_verified: appData.is_manual_verified,
      penny_drop_status: appData.penny_drop_status,
      penny_drop_remark: appData.penny_drop_remark,
      penny_drop_ref: appData.penny_drop_ref,
      wf_customer_message: appData.wf_customer_message
    } : null;

    const mandateAuthUrl = appData.mandate_access_key
      ? (appData.mandate_authorization_url || null)
      : null;
    const mandateLastError = (() => {
      const key = String(appData.mandate_access_key || '').trim();
      if (key && !/^[a-zA-Z0-9]+$/.test(key) && !key.startsWith('mock-')) return key;
      let raw = appData.mandate_provider_response;
      if (typeof raw === 'string') {
        try {
          raw = JSON.parse(raw);
        } catch {
          raw = null;
        }
      }
      if (!raw || typeof raw !== 'object') return null;
      for (const c of [raw.error_desc, raw.msg, raw.message, raw.data, raw.error_message]) {
        if (typeof c === 'string' && c.trim() && !/^[a-zA-Z0-9]+$/.test(c.trim())) return c.trim();
      }
      return null;
    })();
    const registrationMandateStatus = appData.registration_mandate_status || null;
    const mandateRegistration = appData.mandate_id ? {
      status: registrationMandateStatus,
      mandate_id: appData.mandate_id,
      txnid: appData.mandate_id,
      customer_authentication_id: appData.mandate_customer_auth_id || null,
      nach_txn_id: appData.mandate_nach_txn_id || null,
      access_key: appData.mandate_access_key || null,
      authorization_url: mandateAuthUrl,
      authLink: mandateAuthUrl,
      last_error: mandateLastError,
      needs_reregister: Boolean(mandateLastError && !mandateAuthUrl),
      is_manual_verified: String(appData.mandate_id || '').startsWith('MANUAL-') ? 1 : 0,
    } : null;

    // Prefer loan-application mandate_status (source of truth for badges); fall back to registration row.
    appData.mandate_status = laMandateStatus || registrationMandateStatus || null;

    let esignAssignedBy = esignStatusRows?.[0]?.initiated_by_name || null;

    if (mandateRegistration) {
      mandateRegistration.initiated_by_name = mandateInitiatedByName;
    }

    const videoDeclaration = appData.video_id
      ? enrichMediaField({
        id: appData.video_id,
        status: appData.video_status,
        video_url: appData.video_url,
        verified_at: appData.video_verified_at,
        reviewed_by: appData.video_reviewed_by || null,
        reviewed_by_name: appData.video_reviewed_by_name || null,
        reviewed_by_role: appData.video_reviewed_by_role || null,
      }, 'video_url', 'video_display_url', 'video-declarations')
      : null;

    const digitapEsignService = require('../../../../services/kyc/digitapEsignService');
    const esignDocsLite = Array.isArray(esignStatusRows) ? esignStatusRows : [];
    const esignDocs = esignDocsLite.map((doc) => {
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

    const storedEsignStatus = String(appData.esign_status || '').toLowerCase();
    const storedAppStatus = String(appData.application_status || '').toLowerCase();
    const applicationAlreadySigned =
      ['signed', 'completed', 'success'].includes(storedEsignStatus) ||
      storedAppStatus === 'esign_completed';
    const docState = (doc) => String(doc?.esign_status || doc?.status || '').toLowerCase();
    const signedDocStates = ['signed', 'completed', 'success'];
    const openDocStates = ['initiated', 'pending', 'sent'];

    if (esignDocsLite.length > 0) {
      const forThisApp = esignDocsLite.filter(
        (doc) => String(doc.loan_application_id) === String(applicationId)
      );
      // Rows are newest first. A leftover "sent" row must not hide a signed agreement.
      const latestAgreement =
        forThisApp.find((doc) => doc.document_type === 'loan_agreement') ||
        forThisApp[0] ||
        null;
      const latestState = docState(latestAgreement);
      const latestSigned = signedDocStates.includes(latestState);

      if (latestSigned || applicationAlreadySigned) {
        appData.esign_status = 'completed';
      } else if (openDocStates.includes(latestState)) {
        appData.esign_status = 'initiated';
      } else {
        appData.esign_status = 'pending';
      }

      appData.esign_request_id =
        latestAgreement?.esign_request_id || appData.esign_request_id || null;
      const latestMapped =
        esignDocs.find((d) => String(d.id) === String(latestAgreement?.id)) ||
        esignDocs.find((d) => d.document_type === 'loan_agreement') ||
        esignDocs[0] ||
        null;
      appData.esign_signing_url = latestMapped?.signing_link || null;
      appData.esign_token_id = latestMapped?.token_id || null;
      appData.esign_identifier = latestMapped?.identifier || null;
    } else if (applicationAlreadySigned) {
      appData.esign_status = 'completed';
    } else {
      appData.esign_status = 'pending';
      appData.esign_request_id = null;
      appData.esign_signing_url = null;
      appData.esign_token_id = null;
      appData.esign_identifier = null;
    }

    // Auto-debit (mandate) — only after customer has signed the loan agreement
    const autoDebitEnabled = appData.esign_status === 'completed';

    // Audit activity logs are lazy-loaded via /history — do not pretend they are embedded.
    const history = [];

    // Remove duplicated fields from appData to keep the application object clean
    const keysToRemove = [
      'login_mobile', 'email', 'profile_id', 'profile_full_name', 'profile_mobile',
      'profile_pancard', 'profile_pancard_verified', 'dob', 'gender', 'personal_email',
      'personal_email_verified', 'employment_type', 'company_name', 'company_type', 'salary_mode',
      'next_salary_date', 'net_monthly_income', 'pincode', 'city', 'state', 'current_address',
      'office_address', 'address', 'alternate_mobile', 'profile_completion_percent', 'user_type', 'office_email', 'office_email_verified',
      'residence_since_months', 'current_job_joining_date', 'total_work_experience_months',
      'profile_max_loan_amount', 'profile_max_tenure_days', 'eligibility_status', 'eligibility_checked_at',
      'kyc_type', 'kyc_status', 'aadhaar_name', 'aadhaar_number_masked', 'aadhaar_photo_url',
      'aadhaar_dob', 'aadhaar_gender', 'aadhaar_address', 'kyc_verified_at', 'digio_request_id',
      'digilocker_code', 'selfie_id', 'selfie_status', 'selfie_url', 'face_match_score', 'face_match_status',
      'liveness_check', 'selfie_latitude', 'selfie_longitude', 'selfie_wf_status', 'selfie_wf_reason_code', 'selfie_wf_customer_message', 'disbursal_bank_name', 'branch_name',
      'account_holder_name', 'disbursal_account_number', 'account_number_masked', 'ifsc_code', 'account_type',
      'upi_id', 'bank_is_verified', 'penny_drop_status', 'penny_drop_remark', 'penny_drop_ref',
      'wf_customer_message', 'is_manual_verified',
      'video_id', 'video_status', 'video_url',
      'video_verified_at', 'video_reviewed_by', 'video_reviewed_by_name', 'video_reviewed_by_role',
      // Keep application.mandate_status for badges; strip registration-only aliases
      'registration_mandate_status', 'mandate_id', 'mandate_access_key',
      'mandate_customer_auth_id', 'mandate_nach_txn_id', 'mandate_provider_response',
      'mandate_authorization_url',
      'uan', 'uan_status', 'moonlighting_detected', 'employment_history', 'uan_verified_at',
      'verification_response'
    ];

    keysToRemove.forEach(key => delete appData[key]);

    const disbursementPunch = disbursementPunchRow || null;

    return {
      application: appData,
      profile: profile || null,
      employment: employment || null,
      autoDebitEnabled,
      kyc_details: kyc ? {
        ...kyc,
        digio_status: kyc.verification_status,
        digio_request_id: (kyc.digio_request_id || kyc.digilocker_code)
      } : null,
      // Empty placeholders — filled by section APIs when tabs open
      residenceProofs: [],
      references: references || [],
      steps: [],
      selfie,
      bankStatements: [],
      bankDetails,
      salarySlips: [],
      esignDocs,
      videoDeclaration,
      mandateRegistration: mandateRegistration || null,
      disbursementPunch,
      esignAssignedBy,
      history,
      statusHistory: [],
      reapplicationData,
      pan_verification: null,
      breSummary: breSummary || null,
      hasFullHistory: false,
      sectionsLoaded: {
        documents: false,
        kyc: false,
        bank: false,
        journey: false,
      },
    };
  },

  async getLoanAuditLogs(applicationId, filters = {}) {
    const { page = 1, limit = 50 } = filters;
    const offset = (page - 1) * limit;

    const logs = await db.queryAll(`
      SELECT l.id, l.admin_id, l.action_type, l.target_table, l.target_id, l.old_data, l.new_data, 
             l.ip_address, l.created_at, a.full_name as admin_name, r.role_name
      FROM ${TABLES.ADMIN_ACTIVITY_LOGS} l
      LEFT JOIN tbl_admins a ON l.admin_id = a.id
      LEFT JOIN tbl_roles r ON a.role_id = r.id
      WHERE l.target_table = 'tbl_loan_applications' AND l.target_id = ?
      ORDER BY l.created_at DESC
      LIMIT ? OFFSET ?
    `, [applicationId, parseInt(limit), offset]);

    const totalResult = await db.query(`
      SELECT COUNT(*) as total 
      FROM ${TABLES.ADMIN_ACTIVITY_LOGS} 
      WHERE target_table = 'tbl_loan_applications' AND target_id = ?
    `, [applicationId]);

    const parsedLogs = logs.map(l => {
      let parsed = { ...l };
      if (parsed.old_data && typeof parsed.old_data === 'string') {
        try { parsed.old_data = JSON.parse(parsed.old_data); } catch (e) { }
      }
      if (parsed.new_data && typeof parsed.new_data === 'string') {
        try { parsed.new_data = JSON.parse(parsed.new_data); } catch (e) { }
      }
      return parsed;
    });

    return {
      logs: parsedLogs,
      pagination: formatPagination(page, limit, totalResult?.total || 0)
    };
  },

  async updateLoanApplicationStatus(applicationId, statusData, adminId, ipAddress = null, roleCodeFromToken = null) {
    const { status, rejectionReason, approvedAmount, tenureMonths, interestRate, admin_remarks } = statusData;

    if (status === APPLICATION_STATUS.REJECTED) {
      const { isValidRejectionReason } = require('../../../../config/rejectionReasons');
      const reason = String(rejectionReason || '').trim();
      if (!reason) {
        throw new Error('Rejection reason is required');
      }
      if (!isValidRejectionReason(reason)) {
        throw new Error('Please select at least one valid rejection reason');
      }
    }

    let roleCode = roleCodeFromToken;
    if (!roleCode) {
      const adminRoleData = await db.query(
        `SELECT r.role_code FROM tbl_admins a 
         JOIN tbl_roles r ON a.role_id = r.id 
         WHERE a.id = ?`,
        [adminId]
      );
      roleCode = adminRoleData?.role_code;
    }

    // Fetch Application
    const application = await db.select(TABLES.LOAN_APPLICATIONS, 'id, user_id, lead_id, loan_account_number, application_status, principal_amount, tenure_days, approved_amount, approved_interest_rate, applied_interest_rate_daily, total_repayment_amount, total_deductions, disbursement_amount, due_date, video_declaration_url, esign_status, esign_completed_at', 'id = ?', [applicationId]);
    if (!application) {
      throw new Error('Application not found');
    }
    const loanRef = publicLoanRef(application) || String(application.id);

    const canReopenRejected =
      application.application_status === APPLICATION_STATUS.REJECTED &&
      status === APPLICATION_STATUS.UNDER_REVIEW &&
      normalizeRoleCode(roleCode) === 'super_admin';

    // 🛡️ READ-ONLY WORKFLOW GUARD
    if (
      [APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.CLOSED].includes(application.application_status) &&
      !canReopenRejected
    ) {
      throw new Error(`This application is in a terminal state (${application.application_status.replace(/_/g, ' ')}) and cannot be modified.`);
    }

    if (application.application_status === APPLICATION_STATUS.OFFER_REJECTED) {
      const allowedFromOfferRejected = [
        APPLICATION_STATUS.OFFER_SENT,
        APPLICATION_STATUS.APPROVED,
        APPLICATION_STATUS.REJECTED,
        APPLICATION_STATUS.CANCELLED,
      ];
      if (!allowedFromOfferRejected.includes(status)) {
        throw new Error('This application offer was rejected. Only re-sending an offer, approving, or rejecting/cancelling is permitted.');
      }
    }

    const isEsignCompleted =
      String(application.esign_status || '').toLowerCase() === 'completed' ||
      Boolean(application.esign_completed_at) ||
      ['esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed', 'defaulted'].includes(String(application.application_status || '').toLowerCase());

    if (isEsignCompleted) {
      const allowedPostEsignTransitions = [
        APPLICATION_STATUS.ESIGN_COMPLETED,
        APPLICATION_STATUS.MANDATE_PENDING,
        APPLICATION_STATUS.PAYMENT_PENDING,
        APPLICATION_STATUS.DISBURSED,
        APPLICATION_STATUS.CLOSED,
        APPLICATION_STATUS.DEFAULTED,
        APPLICATION_STATUS.CANCELLED,
        APPLICATION_STATUS.REJECTED,
      ];
      if (!allowedPostEsignTransitions.includes(status)) {
        throw new Error(
          'Case is locked: Customer has completed e-sign. The loan agreement is signed and the case cannot be rolled back, edited, or modified.'
        );
      }
      if (approvedAmount !== undefined || tenureMonths !== undefined || interestRate !== undefined) {
        throw new Error(
          'Case is locked: Loan parameters (amount, tenure, rate) cannot be updated after customer e-sign completion.'
        );
      }
    }

    // ==========================================
    // 🛡️ STATE MACHINE VALIDATION (Phase 3)
    // Prevent illogical jumps (e.g. DRAFT -> DISBURSED)
    // ==========================================
    const ALLOWED_TRANSITIONS = {
      [APPLICATION_STATUS.DRAFT]: [
        APPLICATION_STATUS.CANCELLED,
        APPLICATION_STATUS.REJECTED,
      ],
      [APPLICATION_STATUS.SUBMITTED]: [
        APPLICATION_STATUS.UNDER_REVIEW,
        APPLICATION_STATUS.REJECTED,
        APPLICATION_STATUS.PENDING_ELIGIBILITY,
        APPLICATION_STATUS.PENDING_PD,
        APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
        APPLICATION_STATUS.RECOMMENDED
      ],
      [APPLICATION_STATUS.UNDER_REVIEW]: [
        APPLICATION_STATUS.REJECTED,
        APPLICATION_STATUS.PENDING_ELIGIBILITY,
        APPLICATION_STATUS.PENDING_PD,
        APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
        APPLICATION_STATUS.RECOMMENDED
      ],
      [APPLICATION_STATUS.PENDING_PD]: [
        APPLICATION_STATUS.UNDER_REVIEW,
        APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
        APPLICATION_STATUS.RECOMMENDED,
        APPLICATION_STATUS.REJECTED
      ],
      [APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER]: [
        APPLICATION_STATUS.UNDER_REVIEW,
        APPLICATION_STATUS.PENDING_PD,
        APPLICATION_STATUS.RECOMMENDED,
        APPLICATION_STATUS.REJECTED,
      ],
      [APPLICATION_STATUS.RECOMMENDED]: [
        APPLICATION_STATUS.APPROVED,
        APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
        APPLICATION_STATUS.OFFER_SENT,
        APPLICATION_STATUS.REJECTED
      ],
      [APPLICATION_STATUS.APPROVED]: [APPLICATION_STATUS.OFFER_SENT, APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER, APPLICATION_STATUS.REJECTED, APPLICATION_STATUS.CANCELLED],
      [APPLICATION_STATUS.OFFER_REJECTED]: [
        APPLICATION_STATUS.OFFER_SENT,
        APPLICATION_STATUS.APPROVED,
        APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
        APPLICATION_STATUS.REJECTED,
        APPLICATION_STATUS.CANCELLED,
      ],
      [APPLICATION_STATUS.OFFER_SENT]: [
        APPLICATION_STATUS.OFFER_ACCEPTED,
        APPLICATION_STATUS.VIDEO_DECLARATION_PENDING,
        APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED,
        APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
        APPLICATION_STATUS.REJECTED,
        APPLICATION_STATUS.CANCELLED
      ],
      [APPLICATION_STATUS.OFFER_ACCEPTED]: [
        APPLICATION_STATUS.VIDEO_DECLARATION_PENDING,
        APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED,
        APPLICATION_STATUS.OFFER_SENT,
        APPLICATION_STATUS.APPROVED,
        APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
        APPLICATION_STATUS.REJECTED,
        APPLICATION_STATUS.CANCELLED
      ],
      [APPLICATION_STATUS.VIDEO_DECLARATION_PENDING]: [
        APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED,
        APPLICATION_STATUS.OFFER_SENT,
        APPLICATION_STATUS.APPROVED,
        APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
        APPLICATION_STATUS.REJECTED,
        APPLICATION_STATUS.CANCELLED
      ],
      [APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED]: [
        APPLICATION_STATUS.VIDEO_DECLARATION_PENDING,
        APPLICATION_STATUS.VIDEO_DECLARATION_REJECTED,
        APPLICATION_STATUS.ESIGN_PENDING,
        APPLICATION_STATUS.OFFER_SENT,
        APPLICATION_STATUS.APPROVED,
        APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
        APPLICATION_STATUS.REJECTED,
        APPLICATION_STATUS.CANCELLED
      ],
      [APPLICATION_STATUS.VIDEO_DECLARATION_REJECTED]: [
        APPLICATION_STATUS.VIDEO_DECLARATION_PENDING,
        APPLICATION_STATUS.OFFER_SENT,
        APPLICATION_STATUS.APPROVED,
        APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER,
        APPLICATION_STATUS.REJECTED,
        APPLICATION_STATUS.CANCELLED
      ],
      [APPLICATION_STATUS.ESIGN_PENDING]: [APPLICATION_STATUS.ESIGN_COMPLETED],
      [APPLICATION_STATUS.ESIGN_COMPLETED]: [APPLICATION_STATUS.MANDATE_PENDING], // Face match is internal state of selfie
      [APPLICATION_STATUS.MANDATE_PENDING]: [APPLICATION_STATUS.PAYMENT_PENDING],
      [APPLICATION_STATUS.PAYMENT_PENDING]: [APPLICATION_STATUS.DISBURSED, APPLICATION_STATUS.CANCELLED, APPLICATION_STATUS.REJECTED],
      [APPLICATION_STATUS.DISBURSED]: [APPLICATION_STATUS.CLOSED, APPLICATION_STATUS.DEFAULTED]
    };

    const currentStatus = application.application_status;
    const allowedForCurrent = ALLOWED_TRANSITIONS[currentStatus] || [];

    // approved -> approved skips the transition check yet re-sends the sanction letter without moving the case
    if (currentStatus === APPLICATION_STATUS.APPROVED && status === APPLICATION_STATUS.APPROVED) {
      throw new Error('Case is already sanctioned. Use Send offer to customer to send the offer.');
    }

    // Strict Status-Based Workflow Guard: Draft applications cannot be moved forward into processing or offer by staff
    if (currentStatus === APPLICATION_STATUS.DRAFT && status !== currentStatus) {
      const { assertValidTransitionFromDraft } = require('../workflow/loanWorkflowGateService');
      assertValidTransitionFromDraft(status, roleCode);
    }

    // Only enforce if we're changing status and it's not a super_admin force-override
    if (status !== currentStatus && !isOperatorAdmin(roleCode)) {
      if (!allowedForCurrent.includes(status)) {
        throw new Error(`Invalid Status Transition: Cannot move from '${currentStatus}' to '${status}'.`);
      }
    }

    // Enforce Role-Based Permissions
    if (roleCode && !isOperatorAdmin(roleCode)) {
      // Telecaller: View only / Intake
      if (roleCode === 'telecaller') {
        const allowed = ['draft', 'submitted', 'pending_eligibility', 'rejected'];
        if (!allowed.includes(status)) {
          throw new Error('Permission Denied: Telecallers cannot change status beyond Eligibility Check.');
        }
        if (status === 'rejected' && currentStatus !== APPLICATION_STATUS.DRAFT) {
          throw new Error('Permission Denied: Telecallers can only reject draft applications.');
        }
      }

      // Credit Manager: Verify docs, PD -> RECOMMENDED
      if (roleCode === 'credit_manager') {
        const allowed = ['submitted', 'under_review', 'pending_pd', 'recommended', 'rejected', 'pending_eligibility', 'returned_to_credit_manager'];
        if (!allowed.includes(status)) {
          throw new Error('Permission Denied: Credit Managers cannot Approve or Disburse applications.');
        }
      }

      // Underwriter and Approver: credit case work, then approve / send offer
      if (roleCode === 'underwriter' || roleCode === 'approver') {
        const allowed = [
          'submitted',
          'under_review',
          'pending_pd',
          'pending_eligibility',
          'recommended',
          'returned_to_credit_manager',
          'approved',
          'rejected',
          'offer_sent',
        ];
        if (currentStatus === APPLICATION_STATUS.PAYMENT_PENDING) {
          allowed.push(APPLICATION_STATUS.CANCELLED);
        }
        if (!allowed.includes(status)) {
          throw new Error('Permission Denied: Underwriters and Approvers cannot move the case to this status.');
        }
        if (status === 'approved' && !['recommended', 'approved', 'offer_sent', 'offer_rejected'].includes(currentStatus)) {
          throw new Error('Strict Gate: Approve is only allowed after the case has been Recommended.');
        }
      }

      // Operations Manager: Disburse, verify video
      if (roleCode === 'operations_manager' || roleCode === 'operations') {
        if (status === 'recommended' || status === 'approved') {
          throw new Error('Permission Denied: Operations cannot formally recommend or approve loans.');
        }
      }
    }

    // === ROLE & WORKFLOW GATES ===

    // Strict gate: credit manager (and other roles) cannot recommend/approve/send offer without verifications.
    // Super admin may override for testing/emergency.
    const decisionStatusesRequiringGates = [
      APPLICATION_STATUS.RECOMMENDED,
      APPLICATION_STATUS.APPROVED,
      APPLICATION_STATUS.OFFER_SENT,
    ];
    if (decisionStatusesRequiringGates.includes(status) && !isOperatorAdmin(roleCode)) {
      const { assertStaffDecisionGates } = require('../../../bre/service/breStaffTrigger');
      const alreadySanctioned = [
        APPLICATION_STATUS.APPROVED,
        APPLICATION_STATUS.OFFER_SENT,
        APPLICATION_STATUS.OFFER_REJECTED,
        APPLICATION_STATUS.VIDEO_DECLARATION_PENDING,
        APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED,
        APPLICATION_STATUS.VIDEO_DECLARATION_REJECTED,
      ].includes(application.application_status);
      await assertStaffDecisionGates(application.user_id, applicationId, roleCode, {
        skipBreAndCreditReject: alreadySanctioned,
      });
    }

    // 🔥 STRICT LOAN JOURNEY: Enforce sequential status transitions

    // No e-Sign without video verification (Superadmin bypass)
    if (status === APPLICATION_STATUS.ESIGN_PENDING && !isOperatorAdmin(roleCode)) {
      const videoDeclaration = await db.select(
        TABLES.VIDEO_DECLARATIONS, 'status',
        'loan_application_id = ? ORDER BY id DESC LIMIT 1',
        [applicationId]
      );
      if (!videoDeclaration || videoDeclaration.status !== 'verified') {
        throw new Error('Cannot move to e-Sign: Video declaration must be verified first.');
      }
    }

    // Disbursement must go through Disbursal Sheet punch — not a status PATCH (including Super Admin)
    if (status === APPLICATION_STATUS.DISBURSED) {
      throw new Error(
        'Disbursement must be completed via Disbursal Sheet → Apply Reference. Status PATCH cannot mark a loan disbursed.'
      );
    }

    if (status === APPLICATION_STATUS.APPROVED) {
      await assignLoanAccountNumber(applicationId).catch((e) => console.error('[LAN] status approved:', e.message));
    }

    const updateData = { application_status: status };
    if (admin_remarks) updateData.admin_remarks = admin_remarks;
    if (canReopenRejected) {
      updateData.customer_status = APPLICATION_STATUS.UNDER_REVIEW;
      updateData.internal_status = APPLICATION_STATUS.UNDER_REVIEW;
      updateData.rejection_reason = null;
      updateData.rejected_at = null;
    }
    if (status === APPLICATION_STATUS.CANCELLED) {
      updateData.customer_status = APPLICATION_STATUS.CANCELLED;
      updateData.internal_status = APPLICATION_STATUS.CANCELLED;
      updateData.payout_hold = 0;
    }

    // Fetch user and profile for notifications (consolidated into single JOIN)
    const userProfile = await db.query(`
      SELECT u.email, u.mobile, up.full_name, up.personal_email
      FROM ${TABLES.USERS} u
      LEFT JOIN ${TABLES.USER_PROFILES} up ON u.id = up.user_id
      WHERE u.id = ?
    `, [application.user_id]);
    const userEmail = userProfile?.personal_email || userProfile?.email;
    const userName = userProfile?.full_name || 'User';

    if (status === APPLICATION_STATUS.SUBMITTED) {
      if (userEmail) {
        const queued = rabbitmqService.publishNotification(MESSAGE_TYPES.APPLICATION_RECEIVED, {
          userEmail, userName, applicationNumber: loanRef
        });
        if (!queued) await sendApplicationReceivedEmail(userEmail, userName, loanRef).catch(console.error);
      }
    }

    if (status === APPLICATION_STATUS.RECOMMENDED) {
      let recAmount = approvedAmount ? parseFloat(approvedAmount) : null;
      if (!recAmount || Number.isNaN(recAmount)) {
        const profileMax = await db.select(
          TABLES.USER_PROFILES,
          'max_loan_amount',
          'user_id = ?',
          [application.user_id]
        );
        recAmount = parseFloat(
          application.recommended_loan_amount ||
          application.principal_amount ||
          profileMax?.max_loan_amount ||
          0
        );
      }
      if (recAmount > 0) {
        updateData.recommended_loan_amount = recAmount;
      }

      const recTenure = statusData.tenureDays || application.tenure_days || application.recommended_loan_tenure;
      if (recTenure) {
        updateData.recommended_loan_tenure = parseInt(recTenure, 10);
      }

      updateData.internal_status = 'recommended';
    }

    if (status === APPLICATION_STATUS.OFFER_SENT || status === APPLICATION_STATUS.APPROVED) {
      const currentAmount =
        parseFloat(approvedAmount) ||
        parseFloat(application.approved_amount) ||
        parseFloat(application.recommended_loan_amount) ||
        parseFloat(application.principal_amount) ||
        0;

      updateData.approved_amount = currentAmount;

      // Handle Tenure
      if (statusData.tenureDays) {
        updateData.tenure_days = statusData.tenureDays;
        updateData.approved_tenure_months = Math.ceil(statusData.tenureDays / 30);
      } else if (tenureMonths) {
        updateData.approved_tenure_months = tenureMonths;
        updateData.tenure_days = tenureMonths * 30;
      }
      const tenureDays = updateData.tenure_days || application.tenure_days || 28;

      // Handle Interest Rate
      const product = await productService.getProductById(application.product_id || 1);
      let dailyRatePercent = parseFloat(product.default_interest_rate_daily || 1.0);

      if (statusData.interestRateDaily !== undefined && statusData.interestRateDaily !== null) {
        dailyRatePercent = parseFloat(statusData.interestRateDaily);
      } else if (interestRate !== undefined && interestRate !== null) {
        dailyRatePercent = (parseFloat(interestRate) / 365);
      }

      updateData.applied_interest_rate_daily = dailyRatePercent;
      updateData.approved_interest_rate = dailyRatePercent * 365;
      updateData.interest_rate_per_day = dailyRatePercent / 100;

      // Fetch dynamic fees for this product
      const feeStructure = await productService.getDefaultFees(product.id);

      // Centralized Calculation
      const loanCalc = productService.calculateLoanDetails(
        currentAmount,
        tenureDays,
        dailyRatePercent,
        feeStructure
      );

      const getFeeAmount = (code) => {
        const fee = loanCalc.fee_breakdown.find(f => f.fee_code === code);
        return fee ? fee.fee_amount : 0;
      };

      const loanDetails = {
        processingFee: getFeeAmount('process_fee') || getFeeAmount('processing_fee'),
        platformFee: getFeeAmount('platform_fee'),
        kycVerificationFee: getFeeAmount('verification_charges') || getFeeAmount('kyc_fee'),
        convenienceCharges: getFeeAmount('convenience_charges') || getFeeAmount('onboarding_fee') || getFeeAmount('on_boarding_fee'),
        totalFees: loanCalc.total_fees,
        gst: loanCalc.gst_on_fees,
        totalDeductible: loanCalc.total_deductions,
        netDisbursedAmount: loanCalc.disbursement_amount,
        dailyInterestRate: dailyRatePercent.toFixed(3),
        tenorDays: tenureDays,
        totalInterest: loanCalc.interest_amount,
        totalRepayable: loanCalc.total_repayment,
        repaymentDate: moment().add(tenureDays, 'days').format('DD MMM, YYYY'),
        _calculated: loanCalc
      };

      updateData.fee_breakdown = JSON.stringify(loanDetails);
      updateData.total_repayment_amount = loanCalc.total_repayment;
      updateData.total_deductions = loanCalc.total_deductions;
      updateData.disbursement_amount = loanCalc.disbursement_amount;
      updateData.approved_by = adminId;
      updateData.approved_at = moment().format('YYYY-MM-DD HH:mm:ss');

      // Send the professional Sanction Letter email
      console.log(`[AdminService] Preparing to send offer letter. Status: ${status}, UserEmail: ${userEmail}, AppNo: ${loanRef}`);
      if (userEmail) {
        const sanctionUrl = `https://loan.lendigomicrocare.com/dashboard/esign/${encodeURIComponent(application.lead_id || loanRef)}`;

        // Sync customer and internal statuses for consistent dashboard rendering
        updateData.customer_status = status === APPLICATION_STATUS.APPROVED ? 'approved' : 'pending_offer';
        updateData.internal_status = 'offer_sent';

        // Clear rejection reason if previously rejected / offer_rejected
        updateData.rejection_reason = null;

        // Reset previous video declaration & acceptance if re-sending / revising offer
        updateData.video_declaration_url = null;
        updateData.video_verified_at = null;
        updateData.offer_accepted_at = null;
        try {
          await db.update(
            TABLES.VIDEO_DECLARATIONS,
            {
              status: 'rejected',
              rejection_comment: 'Offer revised — customer must record a new video declaration for the updated offer.',
            },
            'loan_application_id = ? AND status IN (?, ?)',
            [applicationId, 'submitted', 'verified']
          );
        } catch (videoResetErr) {
          console.warn('[AdminService] Note on video reset for new offer:', videoResetErr.message);
        }

        // Queue sanction letter email (or fall back to sync)
        const sanctionQueued = rabbitmqService.publishNotification(MESSAGE_TYPES.SANCTION_LETTER, {
          userEmail, userName,
          applicationNumber: loanRef,
          amount: currentAmount,
          sanctionUrl,
          loanDetails
        });
        if (!sanctionQueued) {
          try {
            await sendSanctionLetterEmail(userEmail, userName, loanRef, currentAmount, sanctionUrl, loanDetails);
            console.log(`[AdminService] Offer letter sent successfully to ${userEmail}`);
          } catch (emailErr) {
            console.error(`[AdminService] Failed to send offer letter:`, emailErr);
          }
        }

        // NOTE: Redundant sendLoanApprovalEmail removed to avoid EMI-based confusion for bullet loans.
        // Sanction Letter (KFS) already contains all necessary loan details.
      } else {
        console.warn(`[AdminService] Cannot send offer letter - User email not found for User ID: ${application.user_id}`);
      }
    }

    if (status === APPLICATION_STATUS.ESIGN_PENDING) {
      if (userEmail) {
        const queued = rabbitmqService.publishNotification(MESSAGE_TYPES.ESIGN_PENDING, {
          userEmail, userName, applicationNumber: loanRef
        });
        if (!queued) await sendEsignPendingEmail(userEmail, userName, loanRef).catch(console.error);
      }
    }

    if (status === APPLICATION_STATUS.REJECTED || status === APPLICATION_STATUS.OFFER_REJECTED) {
      updateData.rejection_reason = rejectionReason;
      updateData.rejected_at = moment().format('YYYY-MM-DD HH:mm:ss');
    }

    if (
      status === APPLICATION_STATUS.REJECTED ||
      status === APPLICATION_STATUS.OFFER_REJECTED ||
      status === APPLICATION_STATUS.CANCELLED
    ) {
      updateData.payout_hold = 0;
      try {
        const disbursalSheetService = require('../disbursement/disbursalSheetService');
        await disbursalSheetService.failOpenSheetRowsForApplication(
          applicationId,
          `Application ${status} — removed from disbursal sheet`
        );
      } catch (e) {
        console.error('[DisbursalSheet] fail open rows on reject:', e.message);
      }
    }

    if (status === APPLICATION_STATUS.DISBURSED) {
      updateData.disbursed_at = moment().format('YYYY-MM-DD HH:mm:ss');

      // Queue disbursement email (or fall back to sync)
      if (userEmail) {
        const queued = rabbitmqService.publishNotification(MESSAGE_TYPES.DISBURSEMENT, {
          userEmail, userName,
          applicationNumber: loanRef,
          amount: application.approved_amount || application.principal_amount
        });
        if (!queued) {
          await sendDisbursementEmail(userEmail, userName, loanRef, application.approved_amount || application.principal_amount).catch(console.error);
        }
      }
    }

    if (status === APPLICATION_STATUS.CLOSED) {
      updateData.closed_at = moment().format('YYYY-MM-DD HH:mm:ss');
    }

    if (status === APPLICATION_STATUS.SUBMITTED) {
      updateData.application_completed_at = moment().format('YYYY-MM-DD HH:mm:ss');
    }

    await db.update(TABLES.LOAN_APPLICATIONS, updateData, 'id = ?', [applicationId]);

    if (status === APPLICATION_STATUS.OFFER_SENT || status === APPLICATION_STATUS.APPROVED) {
      try {
        const camService = require('../cam/camService');
        let pfFee = null;
        if (updateData.fee_breakdown) {
          try {
            const parsed = JSON.parse(updateData.fee_breakdown);
            const fee = parsed?._calculated?.fee_breakdown?.find((f) => f.fee_code === 'process_fee');
            if (fee?.fee_percent != null) pfFee = fee.fee_percent;
          } catch { /* noop */ }
        }
        await camService.syncCamFromLoanTerms(applicationId, {
          approvedAmount: updateData.approved_amount,
          tenureDays: updateData.tenure_days,
          roiPct: updateData.applied_interest_rate_daily,
          adminFeePct: pfFee,
        }, adminId);
      } catch (camErr) {
        console.warn('[AdminService] Note on CAM sync after offer status update:', camErr.message);
      }
    }

    if (status === APPLICATION_STATUS.SUBMITTED) {
      await assignCreditManagerOnSubmit(applicationId, adminId).catch((e) =>
        console.error('[CreditAssign] status submit:', e.message)
      );
    }

    if (status === APPLICATION_STATUS.RECOMMENDED) {
      const underwriterAllocationService = require('../allocation/underwriterAllocationService');
      await underwriterAllocationService.assignUnderwriterIfUnassigned(applicationId, adminId).catch((e) =>
        console.error('[UWAssign] status recommended:', e.message)
      );
      await underwriterAllocationService.autoAssignUnderwriters(adminId).catch((e) =>
        console.error('[UWAssign] status recommended catch-up:', e.message)
      );
    }

    if (
      status === APPLICATION_STATUS.ESIGN_PENDING ||
      status === APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED ||
      status === APPLICATION_STATUS.VIDEO_DECLARATION_PENDING
    ) {
      const opsAllocationService = require('../allocation/opsAllocationService');
      await opsAllocationService.assignOpsManagerIfUnassigned(applicationId, adminId).catch((e) =>
        console.error('[OpsAssign] status ops handoff:', e.message)
      );
      await opsAllocationService.autoAssignOpsManagers(adminId).catch((e) =>
        console.error('[OpsAssign] status ops catch-up:', e.message)
      );
    }

    const { clearApplicationStakeholderCaches } = require('../../../../middleware/cacheMiddleware');
    await clearApplicationStakeholderCaches(applicationId, adminId).catch((e) =>
      console.error('[Cache] status update stakeholder clear:', e.message)
    );

    if (status === APPLICATION_STATUS.DEFAULTED) {
      try {
        const creditPolicyService = require('../../../loan/services/credit-policy/creditPolicyService');
        await creditPolicyService.applyDefaultBlock(application.user_id, applicationId, adminId);
      } catch (creditErr) {
        console.error('[AdminLoan] Default credit policy:', creditErr.message);
      }
    }

    await logAdminActivity(
      adminId,
      'UPDATE_LOAN_STATUS',
      'tbl_loan_applications',
      applicationId,
      application.user_id,
      { status: application.application_status },
      { status, rejectionReason, approvedAmount, admin_remarks },
      ipAddress
    );

    // Record Event Stream: Status Change (queue or fallback to sync)
    const eventQueued = rabbitmqService.publishEvent(`ADMIN_STATUS_CHANGE_${status.toUpperCase()}`, {
      targetTable: TABLES.LOAN_APPLICATIONS,
      targetId: applicationId,
      adminId,
      payload: {
        oldStatus: application.application_status,
        newStatus: status,
        remarks: admin_remarks
      }
    });
    if (!eventQueued) {
      await eventService.recordEvent({
        eventType: `ADMIN_STATUS_CHANGE_${status.toUpperCase()}`,
        targetTable: TABLES.LOAN_APPLICATIONS,
        targetId: applicationId,
        adminId,
        payload: { oldStatus: application.application_status, newStatus: status, remarks: admin_remarks }
      });
    }

    return { application_status: status, userId: application.user_id };

  },

  async getApplicationCountsByStatus(roleId, adminId) {
    const cacheKey = `status-counts:${roleId || 0}:${adminId || 0}`;
    const cached = STATUS_COUNTS_L1.get(cacheKey);
    if (cached && Date.now() - cached.ts < STATUS_COUNTS_TTL_MS) {
      return cached.data;
    }

    let where = '1=1';
    let params = [];

    // Role-based filtering logic
    if (roleId && roleId !== 1) { // 1 is Super Admin
      const statuses = await db.queryAll(`
        SELECT status_code FROM tbl_role_status_access 
        WHERE role_id = ? AND can_view = 1
      `, [roleId]);

      const roleKey = String(roleId);
      const now = Date.now();
      let roleCode = null;
      const roleHit = ROLE_CODES_L1.get(roleKey);
      if (roleHit && now - roleHit.ts < ROLE_CODES_TTL_MS) {
        roleCode = roleHit.roleCode;
      } else {
        const roleRow = await db.query(`SELECT role_code FROM ${TABLES.ROLES} WHERE id = ?`, [roleId]);
        roleCode = roleRow?.role_code || null;
        ROLE_CODES_L1.set(roleKey, { roleCode, ts: now });
      }

      const allowedStatuses = withRolePipelineStatuses(roleCode, (statuses || []).map(s => s.status_code));
      if (allowedStatuses.length === 0) {
        return {};
      }
      where += ` AND application_status IN (${allowedStatuses.map(() => '?').join(',')})`;
      params.push(...allowedStatuses);

      // Telecaller specific: only see assigned, except disbursed loans (view-only, all of them)
      if (roleId === 2) {
        where += ` AND (assigned_to = ? OR application_status = 'disbursed')`;
        params.push(adminId);
      } else {
        if (roleCode === 'credit_manager' && adminId) {
          // Keep assigned cases, drafts, and shared closed/rejected/disbursed in separate queries
          // so each count can use its status or assignment index without an unindexed OR.
          const allowedWithoutDraft = allowedStatuses.filter((s) => s !== 'draft');
          const assignedStatuses = allowedWithoutDraft.filter(
            (s) => !CREDIT_MANAGER_SHARED_STATUS_SET.has(s)
          );
          const sharedStatuses = CREDIT_MANAGER_SHARED_STATUSES.filter((s) =>
            allowedStatuses.includes(s)
          );
          const inPlaceholders = assignedStatuses.map(() => '?').join(',');
          const sharedPlaceholders = sharedStatuses.map(() => '?').join(',');
          const [assignedResults, draftResult, sharedResults] = await Promise.all([
            assignedStatuses.length > 0
              ? db.queryAll(
                `SELECT application_status as status, COUNT(*) as count,
                          SUM(mandate_status = 'failed') as mandate_failed
                   FROM tbl_loan_applications 
                   WHERE credit_assigned_to = ? AND application_status IN (${inPlaceholders})
                   GROUP BY application_status`,
                [adminId, ...assignedStatuses]
              )
              : Promise.resolve([]),
            allowedStatuses.includes('draft')
              ? db.query(
                `SELECT COUNT(*) as count 
                   FROM tbl_loan_applications 
                   WHERE credit_assigned_to = ?
                     AND application_status = 'draft'`,
                [adminId]
              )
              : Promise.resolve(null),
            sharedStatuses.length > 0
              ? db.queryAll(
                `SELECT application_status AS status, COUNT(*) AS count,
                        SUM(mandate_status = 'failed') AS mandate_failed
                   FROM tbl_loan_applications
                   WHERE application_status IN (${sharedPlaceholders})
                   GROUP BY application_status`,
                sharedStatuses
              )
              : Promise.resolve([]),
          ]);

          const counts = statusCountsFromRows(
            [...assignedResults, ...(sharedResults || [])],
            draftResult && draftResult.count != null ? draftResult.count : null
          );
          STATUS_COUNTS_L1.set(cacheKey, { data: counts, ts: Date.now() });
          return counts;
        } else if (roleCode === 'underwriter' && adminId) {
          where += ` AND underwriter_assigned_to = ?`;
          params.push(adminId);
        } else if ((roleCode === 'operations_manager' || roleCode === 'operations') && adminId) {
          where += ` AND ops_assigned_to = ?`;
          params.push(adminId);
        }
      }
    }

    const query = `
      SELECT application_status as status, COUNT(*) as count,
             SUM(mandate_status = 'failed') as mandate_failed
      FROM tbl_loan_applications 
      WHERE ${where}
      GROUP BY application_status
    `;

    const results = await db.queryAll(query, params);
    const counts = statusCountsFromRows(results);

    STATUS_COUNTS_L1.set(cacheKey, { data: counts, ts: Date.now() });
    return counts;
  },

  async getApplicationByToken(token) {
    const raw = String(token || '').trim();
    if (!raw || raw === 'null' || raw === 'undefined') {
      return null;
    }

    // Old fill links used a 64-char assisted_token. New links use lead_id.
    const isLegacyToken = /^[a-f0-9]{64}$/i.test(raw);
    const app = await db.query(
      isLegacyToken
        ? `SELECT id FROM tbl_loan_applications WHERE assisted_token = ?`
        : `SELECT id FROM tbl_loan_applications WHERE lead_id = ?`,
      [raw]
    );
    if (!app) return null;

    // Use module export reference to avoid broken `this` context from ExporterClass pattern.
    // Fill does not need the credit decision.
    return module.exports.getLoanApplicationDetails(app.id, { include: 'core' });
  },
};
