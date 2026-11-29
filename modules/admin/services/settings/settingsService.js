const { db, TABLES, formatPagination, logAdminActivity, ADMIN_STATUS, moment } = require('../shared/shared');
const { normalizeIndianMobile, isValidPAN } = require('../../../../utils/common/helpers');
const bloomFilterAdvanced = require('../../../../utils/identity/bloomFilterAdvanced');

class ExporterClass {
  async getAdmins(role = null) {
    let query = `
      SELECT a.id, a.full_name, a.role_id, a.email, r.role_code
      FROM tbl_admins a
      LEFT JOIN tbl_roles r ON a.role_id = r.id
      WHERE a.status = "active"
    `;
    let params = [];
    if (role) {
      if (isNaN(role)) {
        query += ' AND r.role_code = ?';
      } else {
        query += ' AND a.role_id = ?';
      }
      params.push(role);
    }
    query += ' ORDER BY a.full_name ASC';
    return await db.queryAll(query, params);
  }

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
      SELECT al.id, al.admin_id, al.action_type, al.target_table, al.target_id, al.created_at, 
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
  }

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
      SELECT al.id, al.user_id, al.activity_type, al.endpoint, al.method, al.ip_address, al.user_agent, al.location, al.status_code, al.response_time, al.created_at, 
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
      COUNT(CASE WHEN DATE(created_at) = CURDATE() THEN 1 END) as activity_today
    FROM tbl_user_activity_logs
    WHERE ${where}
    `, params);

    return {
      logs,
      stats,
      pagination: formatPagination(page, limit, totalResult?.total || 0)
    };
  }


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
      `ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`
    );

    const total = await db.count(TABLES.ADMINS, where, params);

    return {
      admins,
      pagination: formatPagination(page, limit, total)
    };
  }

  async updateAdminStatus(targetAdminId, status, adminId) {
    if (parseInt(targetAdminId) === adminId) {
      throw new Error('Cannot modify your own status');
    }

    const admin = await db.select(TABLES.ADMINS, 'id, full_name, role_id, email, status', 'id = ?', [targetAdminId]);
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
  }

  // =========================
  // Settings Management
  // =========================
  async getAllSettings() {
    const settings = await db.selectAll(TABLES.SETTINGS, 'id, setting_key, setting_value, setting_group, description, updated_at');
    return { settings };
  }

  async updateSettings(settings, adminId, ipAddress = null) {
    if (!settings || !Array.isArray(settings)) {
      throw new Error('Settings array required');
    }

    for (const setting of settings) {
      await db.update(TABLES.SETTINGS, { setting_value: setting.value }, 'setting_key = ?', [setting.key]);
    }

    await logAdminActivity(
      adminId,
      'UPDATE_SETTINGS',
      'tbl_settings',
      null,
      null,
      null,
      settings,
      ipAddress
    );

    return { success: true };
  }

  // ==========================================
  // BLOCKED LOCATIONS MANAGEMENT
  // ==========================================

  async getBlockedLocations() {
    try {
      const locations = await db.queryAll(
        `SELECT id, block_type, value, reason, is_active, created_at
         FROM ${TABLES.BLOCKED_LOCATIONS}
         WHERE is_active = 1
         ORDER BY block_type ASC, value ASC`
      );
      return locations || [];
    } catch (err) {
      console.error('[getBlockedLocations]', err.message);
      return [];
    }
  }

  async addBlockedLocation(blockType, value, reason, adminId) {
    // Check if already exists
    const existing = await db.select(
      'tbl_blocked_locations', 'id',
      'block_type = ? AND value = ? AND is_active = 1',
      [blockType, value]
    );
    if (existing) {
      throw new Error(`${blockType === 'state' ? 'State' : 'Pincode'} "${value}" is already blocked`);
    }

    const result = await db.insert('tbl_blocked_locations', {
      block_type: blockType,
      value: value,
      reason: reason || null,
      is_active: 1,
      created_by: adminId
    });

    return { id: result.insertId, block_type: blockType, value, reason };
  }

  async removeBlockedLocation(id) {
    const existing = await db.select('tbl_blocked_locations', 'id', 'id = ?', [id]);
    if (!existing) {
      throw new Error('Blocked location not found');
    }

    await db.update('tbl_blocked_locations', { is_active: 0 }, 'id = ?', [id]);
    return { success: true };
  }

  // ==========================================
  // BLACKLISTED CUSTOMERS MANAGEMENT
  // ==========================================

  async getBlacklistUserSuggestions(limit = 15) {
    const rowLimit = Math.min(Math.max(parseInt(limit, 10) || 15, 1), 30);
    const rows = await db.queryAll(`
      SELECT u.id, u.mobile, up.full_name, up.pancard
      FROM ${TABLES.USERS} u
      INNER JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
      WHERE u.role = 'user'
        AND (up.pancard IS NOT NULL AND up.pancard != '' OR u.mobile IS NOT NULL AND u.mobile != '')
      ORDER BY u.created_at DESC
      LIMIT ?
    `, [rowLimit]);

    return rows.map(r => ({
      id: r.id,
      fullName: r.full_name,
      mobile: r.mobile,
      pan: r.pancard
    }));
  }

  async getBlacklistedCustomers(filters = {}) {
    let { page = 1, limit = 20, search } = filters;
    page = parseInt(page) || 1;
    limit = parseInt(limit) || 20;

    const q = search && typeof search === 'string' ? search.trim() : '';
    const digits = q.replace(/\D/g, '');
    const panLike = q && /^[A-Za-z]{5}[0-9]{4}[A-Za-z]$/.test(q);
    const mobileLike = q && digits.length === 10;

    // Empty search = full paginated list. Partial/invalid search = no matches
    // (UI only sends search when empty or when PAN/mobile is complete).
    if (q && !panLike && !mobileLike) {
      return {
        customers: [],
        pagination: formatPagination(page, limit, 0),
      };
    }

    let where = '1=1';
    const params = [];

    if (mobileLike) {
      where += ' AND b.mobile LIKE ?';
      params.push(`%${digits}%`);
    } else if (panLike) {
      where += ' AND UPPER(b.pan_card) LIKE ?';
      params.push(`%${q.toUpperCase()}%`);
    }

    const offset = (page - 1) * limit;
    const customers = await db.queryAll(`
      SELECT b.id, b.pan_card, b.aadhaar_no_masked, b.mobile, b.reason, b.blacklisted_by, b.blacklisted_at,
             a.full_name as blacklisted_by_name
      FROM ${TABLES.BLACKLISTED_CUSTOMERS} b
      LEFT JOIN ${TABLES.ADMINS} a ON b.blacklisted_by = a.id
      WHERE ${where}
      ORDER BY b.blacklisted_at DESC
      LIMIT ${limit} OFFSET ${offset}
    `, params);

    const totalResult = await db.query(`
      SELECT COUNT(*) as total FROM ${TABLES.BLACKLISTED_CUSTOMERS} b WHERE ${where}
    `, params);

    return {
      customers,
      pagination: formatPagination(page, limit, totalResult?.total || 0)
    };
  }

  async addBlacklistedCustomer(data, adminId) {
    let { pan_card, mobile, aadhaar_no_masked, reason } = data;

    // Normalize inputs (trim and convert case)
    pan_card = pan_card && typeof pan_card === 'string' ? pan_card.trim().toUpperCase() : null;
    mobile = mobile ? normalizeIndianMobile(mobile) : null;
    if (mobile === '') mobile = null;
    aadhaar_no_masked = aadhaar_no_masked && typeof aadhaar_no_masked === 'string' ? aadhaar_no_masked.trim() : null;
    reason = reason && typeof reason === 'string' ? reason.trim() : null;

    // Validation checks
    if (!pan_card && !mobile) {
      throw new Error('At least PAN card or mobile number is required');
    }

    if (pan_card && !isValidPAN(pan_card)) {
      throw new Error(`Invalid PAN card format: "${pan_card}". Must be 10 characters alphanumeric (e.g. ABCDE1234F)`);
    }

    if (mobile && mobile.length !== 10) {
      throw new Error(`Invalid mobile number format: "${mobile}". Must be a 10-digit number`);
    }

    // Check if already blacklisted by PAN or mobile
    if (pan_card) {
      const existingPan = await db.select(TABLES.BLACKLISTED_CUSTOMERS, 'id', 'pan_card = ?', [pan_card]);
      if (existingPan) {
        throw new Error(`PAN ${pan_card} is already blacklisted`);
      }
    }

    if (mobile) {
      const existingMobile = await db.select(TABLES.BLACKLISTED_CUSTOMERS, 'id', 'mobile = ?', [mobile]);
      if (existingMobile) {
        throw new Error(`Mobile ${mobile} is already blacklisted`);
      }
    }

    const result = await db.insert(TABLES.BLACKLISTED_CUSTOMERS, {
      pan_card: pan_card || null,
      mobile: mobile || null,
      aadhaar_no_masked: aadhaar_no_masked || null,
      reason: reason || 'Blacklisted by admin',
      blacklisted_by: adminId,
      blacklisted_at: new Date()
    });

    // Sync to Redis Bloom Filter / Set Cache
    try {
      if (pan_card) await bloomFilterAdvanced.add(bloomFilterAdvanced.keys.BLACKLIST_PAN, pan_card);
      if (mobile) await bloomFilterAdvanced.add(bloomFilterAdvanced.keys.BLACKLIST_MOBILE, mobile);
    } catch (bfErr) {
      console.error('[Blacklist:Cache] Failed to add to Bloom cache:', bfErr.message);
    }

    let targetUserId = null;
    if (mobile) {
      const userRow = await db.select(TABLES.USERS, 'id', 'mobile = ?', [mobile]);
      if (userRow) targetUserId = userRow.id;
    }
    if (!targetUserId && pan_card) {
      const profileRow = await db.select(TABLES.USER_PROFILES, 'user_id', 'pancard = ?', [pan_card]);
      if (profileRow) targetUserId = profileRow.user_id;
    }

    await logAdminActivity(
      adminId,
      'BLACKLIST_CUSTOMER',
      'tbl_blacklisted_customers',
      result.insertId,
      targetUserId,
      null,
      { pan_card, mobile, reason }
    );

    return { id: result.insertId, pan_card, mobile, reason };
  }

  async removeBlacklistedCustomer(id, adminId) {
    const existing = await db.select(TABLES.BLACKLISTED_CUSTOMERS, '*', 'id = ?', [id]);
    if (!existing) {
      throw new Error('Blacklisted customer not found');
    }

    await db.delete(TABLES.BLACKLISTED_CUSTOMERS, 'id = ?', [id]);

    // Sync to Redis Bloom Filter / Set Cache (Remove)
    try {
      if (existing.pan_card) await bloomFilterAdvanced.remove(bloomFilterAdvanced.keys.BLACKLIST_PAN, existing.pan_card);
      if (existing.mobile) await bloomFilterAdvanced.remove(bloomFilterAdvanced.keys.BLACKLIST_MOBILE, existing.mobile);
    } catch (bfErr) {
      console.error('[Blacklist:Cache] Failed to remove from Bloom cache:', bfErr.message);
    }

    let targetUserId = null;
    if (existing.mobile) {
      const userRow = await db.select(TABLES.USERS, 'id', 'mobile = ?', [existing.mobile]);
      if (userRow) targetUserId = userRow.id;
    }
    if (!targetUserId && existing.pan_card) {
      const profileRow = await db.select(TABLES.USER_PROFILES, 'user_id', 'pancard = ?', [existing.pan_card]);
      if (profileRow) targetUserId = profileRow.user_id;
    }

    await logAdminActivity(
      adminId,
      'UNBLACKLIST_CUSTOMER',
      'tbl_blacklisted_customers',
      id,
      targetUserId,
      { pan_card: existing.pan_card, mobile: existing.mobile },
      null
    );

    return { success: true };
  }

  async blacklistFromApplication(applicationId, reason, adminId) {
    // Fetch application + profile to get PAN & mobile
    const app = await db.query(`
      SELECT la.id, la.user_id, la.lead_id, la.loan_account_number,
             up.pancard, up.mobile, up.full_name
      FROM ${TABLES.LOAN_APPLICATIONS} la
      LEFT JOIN ${TABLES.USER_PROFILES} up ON la.user_id = up.user_id
      WHERE la.id = ?
    `, [applicationId]);

    if (!app) {
      throw new Error('Application not found');
    }

    const pancard = app.pancard && typeof app.pancard === 'string' ? app.pancard.trim().toUpperCase() : null;
    const mobile = app.mobile ? normalizeIndianMobile(app.mobile) : null;

    if (!pancard && !mobile) {
      throw new Error('Cannot blacklist: No PAN or mobile found for this customer');
    }

    // Check if already blacklisted
    let existingCheck = [];
    if (pancard) {
      const panCheck = await db.select(TABLES.BLACKLISTED_CUSTOMERS, 'id', 'pan_card = ?', [pancard]);
      if (panCheck) existingCheck.push('PAN');
    }
    if (mobile) {
      const mobileCheck = await db.select(TABLES.BLACKLISTED_CUSTOMERS, 'id', 'mobile = ?', [mobile]);
      if (mobileCheck) existingCheck.push('Mobile');
    }

    if (existingCheck.length > 0) {
      throw new Error(`Customer already blacklisted by ${existingCheck.join(' & ')}`);
    }

    const result = await db.insert(TABLES.BLACKLISTED_CUSTOMERS, {
      pan_card: pancard || null,
      mobile: mobile || null,
      reason: reason || `Blacklisted from application #${app.lead_id || app.loan_account_number || app.id}`,
      blacklisted_by: adminId,
      blacklisted_at: new Date()
    });

    // Sync to Redis Bloom Filter / Set Cache
    try {
      if (pancard) await bloomFilterAdvanced.add(bloomFilterAdvanced.keys.BLACKLIST_PAN, pancard);
      if (mobile) await bloomFilterAdvanced.add(bloomFilterAdvanced.keys.BLACKLIST_MOBILE, mobile);
    } catch (bfErr) {
      console.error('[Blacklist:Cache] Failed to add to Bloom cache:', bfErr.message);
    }

    // Also reject the application if it's not already rejected or in a post-disbursal state
    const currentApp = await db.select(TABLES.LOAN_APPLICATIONS, 'application_status', 'id = ?', [applicationId]);
    let applicationRejected = false;
    if (currentApp && !['rejected', 'closed', 'cancelled', 'disbursed', 'defaulted'].includes(currentApp.application_status)) {
      await db.update(TABLES.LOAN_APPLICATIONS, {
        application_status: 'rejected',
        rejection_reason: `Customer blacklisted: ${reason}`,
        rejected_at: moment().format('YYYY-MM-DD HH:mm:ss')
      }, 'id = ?', [applicationId]);
      applicationRejected = true;

      // Log status change audit
      try {
        const statusAuditService = require('../../../loan/services/journey/statusAuditService');
        await statusAuditService.logApplicationStatusChange({
          applicationId,
          previousStatus: currentApp.application_status,
          newStatus: 'rejected',
          adminId,
          reason: `Customer blacklisted: ${reason}`
        });
      } catch (auditErr) {
        console.error('[Blacklist:Audit:Error] Status audit log failed:', auditErr.message);
      }
    }

    await logAdminActivity(
      adminId,
      'BLACKLIST_FROM_APP',
      'tbl_blacklisted_customers',
      result.insertId,
      app.user_id,
      null,
      { applicationId, pan_card: pancard, mobile, reason, customer_name: app.full_name }
    );

    return {
      id: result.insertId,
      pan_card: pancard,
      mobile,
      reason,
      customer_name: app.full_name,
      application_rejected: applicationRejected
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
