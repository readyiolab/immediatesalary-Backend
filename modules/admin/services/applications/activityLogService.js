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
  assignCreditManager, canFillApplication, s3Service, validateUploadFile,
  repeatCustomerExists, REPEAT_CUSTOMER_EXISTS, REPEAT_CUSTOMER_FILTER_EXISTS, REPEAT_FILTER_HINT,
  ADMIN_DOC_COLUMNS, ADMIN_LOAN_APP_COLUMNS,
} = require('../shared/loanShared');
const {
  APP_DETAIL_L1, APP_DETAIL_TTL_MS, APP_DETAIL_REDIS_TTL_SEC,
  STATUS_COUNTS_L1, STATUS_COUNTS_TTL_MS,
  ROLE_VIEW_STATUSES_L1, ROLE_VIEW_STATUSES_TTL_MS,
  appDetailCacheKey, clearApplicationDetailCache,
} = require('./applicationCache');

module.exports = {
  // =========================
  // Activity Logs
  // =========================
  async getActivityLogs(filters) {
    let { page = 1, limit = 50, adminId, actionType } = filters;

    // Robust parameter parsing
    page = parseInt(page) || 1;
    limit = parseInt(limit) || 50;

    // Handle stringified "undefined" or "null" from frontend
    if (adminId === 'undefined' || adminId === 'null') adminId = null;
    if (actionType === 'undefined' || actionType === 'null') actionType = null;

    let where = '1=1';
    const params = [];

    if (adminId) {
      where += ' AND admin_id = ?';
      params.push(adminId);
    }

    if (actionType) {
      where += ' AND action_type = ?';
      params.push(actionType);
    }

    const offset = (page - 1) * limit;
    const logs = await db.queryAll(`
      SELECT al.id, al.admin_id, al.action_type, al.target_table, al.target_id, al.target_user_id, al.created_at,
             a.email as admin_email, a.full_name as admin_name
      FROM ${TABLES.ADMIN_ACTIVITY_LOGS} al
      LEFT JOIN ${TABLES.ADMINS} a ON al.admin_id = a.id
      WHERE ${where}
      ORDER BY al.created_at DESC
      LIMIT ? OFFSET ?
    `, [...params, Number(limit), Number(offset)]);

    const total = await db.count(TABLES.ADMIN_ACTIVITY_LOGS, where, params);

    return {
      logs,
      pagination: formatPagination(page, limit, total)
    };
  },

  // =========================
  // User Activity Logs (NEW)
  // =========================
  async getUserActivityLogs(filters) {
    let { page = 1, limit = 50, userId, activityType, startDate, endDate, search } = filters;

    // Robust parameter parsing
    page = parseInt(page) || 1;
    limit = parseInt(limit) || 50;

    // Handle stringified "undefined" or "null" from frontend and normalize empty values
    const queryParams = ['userId', 'activityType', 'startDate', 'endDate', 'search'];
    queryParams.forEach(key => {
      if (filters[key] === 'undefined' || filters[key] === 'null' || filters[key] === '' || filters[key] === undefined) {
        filters[key] = null;
      }
    });

    userId = filters.userId;
    activityType = filters.activityType;
    startDate = filters.startDate;
    endDate = filters.endDate;
    search = filters.search;

    let where = '1=1';
    const params = [];

    if (userId) {
      where += ' AND al.user_id = ?';
      params.push(userId);
    }

    if (activityType) {
      where += ' AND al.activity_type = ?';
      params.push(activityType);
    }

    if (startDate) {
      where += ' AND al.created_at >= ?';
      params.push(startDate);
    }

    if (endDate) {
      where += ' AND al.created_at <= ?';
      params.push(endDate);
    }

    if (search) {
      where += ' AND (u.mobile LIKE ? OR up.full_name LIKE ? OR al.ip_address LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const offset = (page - 1) * limit;
    const logs = await db.queryAll(`
      SELECT al.id, al.user_id, al.activity_type, al.ip_address, al.user_agent, al.created_at,
             u.mobile, up.full_name
      FROM tbl_user_activity_logs al
      LEFT JOIN tbl_users u ON al.user_id = u.id
      LEFT JOIN tbl_user_profiles up ON u.id = up.user_id
      WHERE ${where}
      ORDER BY al.created_at DESC
      LIMIT ? OFFSET ?
    `, [...params, Number(limit), Number(offset)]);

    const totalResult = await db.query(`
      SELECT COUNT(*) as total
      FROM tbl_user_activity_logs al
      LEFT JOIN tbl_users u ON al.user_id = u.id
      LEFT JOIN tbl_user_profiles up ON u.id = up.user_id
      WHERE ${where}
    `, params);

    // Get some summary stats for the dashboard
    const stats = await db.query(`
    SELECT
    COUNT(*) as total_logs,
      COUNT(CASE WHEN activity_type = 'login' THEN 1 END) as total_logins,
      COUNT(CASE WHEN activity_type = 'api_call' THEN 1 END) as total_api_calls,
      COUNT(CASE WHEN created_at >= CURDATE() AND created_at < CURDATE() + INTERVAL 1 DAY THEN 1 END) as activity_today
      FROM tbl_user_activity_logs
      WHERE ${where}
    `, params);

    return {
      logs,
      stats,
      pagination: formatPagination(page, limit, totalResult?.total || 0)
    };
  },

  // =========================
  // Admin Management (Super Admin)
  // =========================
  async getAllAdmins(filters) {
    const { page = 1, limit = 20, status, search } = filters;

    let where = '1=1';
    const params = [];

    if (status) {
      where += ' AND status = ?';
      params.push(status);
    }

    if (search) {
      where += ' AND (email LIKE ? OR full_name LIKE ? OR mobile LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const offset = (page - 1) * limit;
    const admins = await db.selectAll(
      TABLES.ADMINS,
      'id, uuid, full_name, email, mobile, role, status, last_login, created_at',
      where,
      params,
      `ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset} `
    );

    const total = await db.count(TABLES.ADMINS, where, params);

    return {
      admins,
      pagination: formatPagination(page, limit, total)
    };
  },

  async updateAdminStatus(targetAdminId, status, adminId) {
    if (parseInt(targetAdminId) === adminId) {
      throw new Error('Cannot modify your own status');
    }

    const admin = await db.select(TABLES.ADMINS, 'id, status', 'id = ?', [targetAdminId]);
    if (!admin) {
      throw new Error('Admin not found');
    }

    await db.update(TABLES.ADMINS, { status }, 'id = ?', [targetAdminId]);

    await logAdminActivity(
      adminId,
      'UPDATE_ADMIN_STATUS',
      'tbl_admins',
      targetAdminId,
      null,
      { status: admin.status },
      { status }
    );

    return { status };
  },
};
