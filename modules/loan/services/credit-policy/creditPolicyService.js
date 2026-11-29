/**
 * Credit & re-loan policy (KreditBee / bank-style gates)
 */
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { getDbTimestamp, normalizeIndianMobile } = require('../../../../utils/common/helpers');
const bloomFilterAdvanced = require('../../../../utils/identity/bloomFilterAdvanced');

const SETTLEMENT_CLOSED_MESSAGE =
  'This loan was closed by settlement. A new loan or reloan is not available.';

const DEFAULT_POLICY = {
  MIN_CIBIL_FIRST_TIME: 600,
  MIN_CIBIL_REPEAT: 650,
  CIBIL_MAX_AGE_DAYS: 90,
  REJECT_COOL_OFF_DAYS: 90,
  SETTLEMENT_COOL_OFF_MONTHS: 12,
  SETTLEMENT_BLACKLIST_WAIVER_PCT: 15,
  DEFAULT_COOL_OFF_MONTHS: 24,
  MAX_BUREAU_OVERDUE_AMOUNT: 50000,
  MAX_BUREAU_DPD: 30,
  NOTIFY_EMAIL: true,
  NOTIFY_SMS: true,
  NOTIFY_COOLOFF_END: true,
};

const SETTING_KEYS = {
  credit_min_cibil_first_time: 'MIN_CIBIL_FIRST_TIME',
  credit_min_cibil_repeat: 'MIN_CIBIL_REPEAT',
  credit_cibil_max_age_days: 'CIBIL_MAX_AGE_DAYS',
  credit_reject_cool_off_days: 'REJECT_COOL_OFF_DAYS',
  credit_settlement_cool_off_months: 'SETTLEMENT_COOL_OFF_MONTHS',
  credit_settlement_blacklist_waiver_pct: 'SETTLEMENT_BLACKLIST_WAIVER_PCT',
  credit_default_cool_off_months: 'DEFAULT_COOL_OFF_MONTHS',
  credit_max_bureau_overdue: 'MAX_BUREAU_OVERDUE_AMOUNT',
  credit_max_bureau_dpd: 'MAX_BUREAU_DPD',
  credit_notify_email: 'NOTIFY_EMAIL',
  credit_notify_sms: 'NOTIFY_SMS',
  credit_notify_cooloff_end: 'NOTIFY_COOLOFF_END',
};

let policyCache = null;
let policyCacheAt = 0;
const POLICY_CACHE_MS = 60 * 1000;

/** Per-user reloan eligibility — expensive multi-query evaluation */
const reloanEligibilityL1 = new Map();
const RELOAN_ELIGIBILITY_L1_MS = 90000;

function invalidateReloanEligibilityCache(userId) {
  if (userId != null) reloanEligibilityL1.delete(String(userId));
}

function addMonths(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function formatDateForUser(d) {
  if (!d) return null;
  return new Date(d).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

class CreditPolicyService {
  invalidateReloanEligibilityCache(userId) {
    invalidateReloanEligibilityCache(userId);
  }

  invalidatePolicyCache() {
    policyCache = null;
    policyCacheAt = 0;
  }

  async getPolicy() {
    if (policyCache && Date.now() - policyCacheAt < POLICY_CACHE_MS) {
      return { ...policyCache };
    }
    const rows = await db.queryAll(
      `SELECT setting_key, setting_value, setting_type FROM ${TABLES.SETTINGS}
       WHERE setting_group = 'credit_policy'`
    );
    const policy = { ...DEFAULT_POLICY };
    for (const row of rows || []) {
      const field = SETTING_KEYS[row.setting_key];
      if (!field) continue;
      if (row.setting_type === 'boolean') {
        policy[field] = row.setting_value === '1' || row.setting_value === 'true';
      } else {
        const n = parseFloat(row.setting_value);
        policy[field] = Number.isNaN(n) ? policy[field] : n;
      }
    }
    policyCache = policy;
    policyCacheAt = Date.now();
    return { ...policy };
  }

  async getPolicySettingsForAdmin() {
    const rows = await db.queryAll(
      `SELECT setting_key, setting_value, setting_type, description, updated_at
       FROM ${TABLES.SETTINGS} WHERE setting_group = 'credit_policy' ORDER BY setting_key`
    );
    const policy = { ...DEFAULT_POLICY };
    for (const row of rows || []) {
      const field = SETTING_KEYS[row.setting_key];
      if (!field) continue;
      if (row.setting_type === 'boolean') {
        policy[field] = row.setting_value === '1' || row.setting_value === 'true';
      } else {
        const n = parseFloat(row.setting_value);
        policy[field] = Number.isNaN(n) ? policy[field] : n;
      }
    }
    policyCache = policy;
    policyCacheAt = Date.now();
    return { settings: rows };
  }

  async updatePolicySettings(settingsArray, adminId) {
    for (const s of settingsArray) {
      if (!SETTING_KEYS[s.key]) continue;
      await db.update(
        TABLES.SETTINGS,
        { setting_value: String(s.value), updated_at: getDbTimestamp() },
        'setting_key = ?',
        [s.key]
      );
    }
    this.invalidatePolicyCache();
    return { policy: await this.getPolicy() };
  }

  async _tryRestoreExpiredCoolOff(userId, profile) {
    if (!profile?.reloan_blocked_until) return profile;
    if (profile.credit_risk_status === 'blocked') return profile;
    const until = new Date(profile.reloan_blocked_until);
    if (until > new Date()) return profile;
    if (await this._hasSettlementClosedLoan(userId)) return profile;

    await this.adminRestoreEligibility(userId, null, 'Cool-off period ended (automatic)', {
      notifyCoolOffEnd: true,
    });
    return this._getProfile(userId);
  }

  async _notifyCreditBlock(userId, { title, message, coolOffUntil, eventCode }) {
    const policy = await this.getPolicy();
    const profile = await this._getProfile(userId);
    const user = await db.select(TABLES.USERS, 'email', 'id = ?', [userId]);

    const notificationService = require('../../../../services/notification/notificationService');
    const name = profile?.full_name || 'Customer';
    const coolOffStr = coolOffUntil ? formatDateForUser(coolOffUntil) : null;

    if (policy.NOTIFY_EMAIL && user?.email) {
      notificationService
        .sendCreditPolicyBlockEmail(user.email, name, message, coolOffStr, eventCode)
        .catch((err) => console.warn('[CreditPolicy] Email:', err.message));
    }
    if (policy.NOTIFY_SMS && profile?.mobile) {
      const sms = coolOffStr
        ? `Immediate Salary: New loan applications paused until ${coolOffStr}. ${message.slice(0, 80)}`
        : `Immediate Salary: ${message.slice(0, 120)}`;
      notificationService.sendCreditPolicySms(profile.mobile, sms).catch((err) =>
        console.warn('[CreditPolicy] SMS:', err.message)
      );
    }
  }

  async _notifyCoolOffEnded(userId) {
    const policy = await this.getPolicy();
    if (!policy.NOTIFY_COOLOFF_END) return;
    const profile = await this._getProfile(userId);
    const user = await db.select(TABLES.USERS, 'email', 'id = ?', [userId]);
    const message =
      'Your cool-off period has ended. You may start a new loan application on Immediate Salary if you meet eligibility criteria.';

    const notificationService = require('../../../../services/notification/notificationService');
    if (user?.email) {
      notificationService
        .sendCreditPolicyCoolOffEndedEmail(user.email, profile?.full_name || 'Customer', message)
        .catch((err) => console.warn('[CreditPolicy] Cool-off email:', err.message));
    }
    if (policy.NOTIFY_SMS && profile?.mobile) {
      notificationService
        .sendCreditPolicySms(
          profile.mobile,
          'Immediate Salary: You may apply for a new loan again. Visit loan.lendigomicrocare.com'
        )
        .catch(() => {});
    }
  }

  async _getProfile(userId) {
    return db.select(
      TABLES.USER_PROFILES,
      'user_id, pancard, mobile, full_name, credit_risk_status, reloan_blocked_until, reloan_block_reason, eligible_for_reloan',
      'user_id = ?',
      [userId]
    );
  }

  async _getLatestCibil(userId) {
    return db.select(
      TABLES.CIBIL_REPORTS,
      `id, cibil_score, total_overdue_amount, days_past_due, defaults_count, settlements_count,
       inquiries_last_30_days, expires_at, report_date, created_at, verification_status`,
      'user_id = ? ORDER BY id DESC LIMIT 1',
      [userId]
    );
  }

  async _isBlacklisted(profile) {
    const pancard = profile?.pancard && typeof profile.pancard === 'string' ? profile.pancard.trim().toUpperCase() : null;
    const mobile = profile?.mobile ? normalizeIndianMobile(profile.mobile) : null;
    if (!pancard && !mobile) return null;

    // Check Bloom Filter first
    try {
      let isPanBlacklisted = false;
      let isMobileBlacklisted = false;

      if (pancard) {
        isPanBlacklisted = await bloomFilterAdvanced.exists(bloomFilterAdvanced.keys.BLACKLIST_PAN, pancard);
      }
      if (mobile) {
        isMobileBlacklisted = await bloomFilterAdvanced.exists(bloomFilterAdvanced.keys.BLACKLIST_MOBILE, mobile);
      }

      // If both are definitely not blacklisted, bypass the DB query entirely
      if (!isPanBlacklisted && !isMobileBlacklisted) {
        return null;
      }
    } catch (bfErr) {
      console.error('[CreditPolicy:Cache] Bloom filter lookup failed:', bfErr.message);
    }

    return db.select(
      TABLES.BLACKLISTED_CUSTOMERS,
      'id, reason',
      '(pan_card = ? AND pan_card != "") OR (mobile = ? AND mobile != "") LIMIT 1',
      [pancard || '', mobile || '']
    );
  }

  async evaluateReloanEligibility(userId) {
    const cacheKey = String(userId);
    const cached = reloanEligibilityL1.get(cacheKey);
    if (cached && Date.now() - cached.ts < RELOAN_ELIGIBILITY_L1_MS) {
      return cached.data;
    }

    const result = await this._evaluateReloanEligibilityCore(userId);
    reloanEligibilityL1.set(cacheKey, { data: result, ts: Date.now() });
    return result;
  }

  /**
   * Latest closed loan was repaid on time (all EMIs paid by due date, or zero penalties).
   * Used for smooth reloan waivers (CIBIL floor / bureau DPD-overdue).
   */
  async hasOnTimeClosedLoan(userId) {
    const latestClosed = await db.query(
      `SELECT id FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE user_id = ? AND application_status = 'closed'
       ORDER BY COALESCE(closed_at, updated_at, id) DESC
       LIMIT 1`,
      [userId]
    );
    if (!latestClosed?.id) return false;

    const loanId = latestClosed.id;
    const summary = await db.query(
      `SELECT
         COUNT(*) AS emi_count,
         SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS paid_count,
         SUM(CASE
               WHEN status = 'paid'
                AND due_date IS NOT NULL
                AND COALESCE(payment_date, paid_at) IS NOT NULL
                AND DATE(COALESCE(payment_date, paid_at)) > DATE(due_date)
               THEN 1 ELSE 0
             END) AS late_count,
         COALESCE(SUM(COALESCE(penalty_component, 0)), 0) AS penalty_sum
       FROM ${TABLES.REPAYMENTS}
       WHERE loan_application_id = ?`,
      [loanId]
    );

    const emiCount = Number(summary?.emi_count || 0);
    if (emiCount === 0) {
      // Closed with no EMI rows — treat as clean book close
      return true;
    }
    const paidCount = Number(summary?.paid_count || 0);
    if (paidCount < emiCount) return false;

    const lateCount = Number(summary?.late_count || 0);
    if (lateCount === 0) return true;

    // Fallback when payment dates are messy: no penalty charged = treat as on-time
    return Number(summary?.penalty_sum || 0) <= 0;
  }

  /**
   * Any settlement-closed loan permanently blocks a new application and a reloan.
   */
  async _hasSettlementClosedLoan(userId) {
    const row = await db.query(
      `SELECT id FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE user_id = ? AND application_status = 'settlement_closed'
       LIMIT 1`,
      [userId]
    );
    return row?.id || null;
  }

  async _assertSettlementAllowsNewLoan(userId) {
    if (await this._hasSettlementClosedLoan(userId)) {
      const err = new Error(SETTLEMENT_CLOSED_MESSAGE);
      err.statusCode = 409;
      err.code = 'INTERNAL_SETTLEMENT';
      throw err;
    }
    const paid = await db.query(
      `SELECT sr.id
       FROM tbl_settlement_requests sr
       INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = sr.loan_application_id
       WHERE sr.user_id = ? AND sr.status = 'settlement_paid'
         AND la.application_status <> 'settlement_closed'
       LIMIT 1`,
      [userId]
    );
    if (!paid?.id) return;
    const err = new Error(SETTLEMENT_CLOSED_MESSAGE);
    err.statusCode = 409;
    err.code = 'INTERNAL_SETTLEMENT';
    throw err;
  }

  /**
   * Latest closed loan was closed by repayment, not via a settlement.
   */
  async _hasNormallyClosedLoan(userId) {
    const latestClosed = await db.query(
      `SELECT id FROM ${TABLES.LOAN_APPLICATIONS}
       WHERE user_id = ? AND application_status = 'closed'
       ORDER BY COALESCE(closed_at, updated_at, id) DESC
       LIMIT 1`,
      [userId]
    );
    if (!latestClosed?.id) return false;

    const settlement = await db.query(
      `SELECT id FROM tbl_settlement_requests
       WHERE loan_application_id = ? AND status = 'settlement_paid'
       LIMIT 1`,
      [latestClosed.id]
    );
    return !settlement?.id;
  }

  async _evaluateReloanEligibilityCore(userId) {
    const checks = [];
    const warnings = [];

    // Parallelize independent database queries
    const [
      POLICY,
      profileRaw,
      cibil,
      settledLoanId,
      closedCount,
      defaultedLoan,
    ] = await Promise.all([
      this.getPolicy(),
      this._getProfile(userId),
      this._getLatestCibil(userId),
      this._hasSettlementClosedLoan(userId),
      db.count(TABLES.LOAN_APPLICATIONS, 'user_id = ? AND application_status = ?', [userId, 'closed']),
      db.select(
        TABLES.LOAN_APPLICATIONS,
        'id, lead_id, loan_account_number',
        'user_id = ? AND application_status = ? ORDER BY id DESC LIMIT 1',
        [userId, 'defaulted']
      ),
    ]);

    let profile = await this._tryRestoreExpiredCoolOff(userId, profileRaw);

    if (settledLoanId) {
      checks.push({ rule: 'INTERNAL_SETTLEMENT', pass: false });
      return this._deny('INTERNAL_SETTLEMENT', SETTLEMENT_CLOSED_MESSAGE, {
        checks,
        loanId: settledLoanId,
      });
    }

    const isRepeat = closedCount > 0;
    // On-time closed (no settlement/default — those deny earlier) → smooth reloan waivers
    const cleanOnTimeRepeat =
      isRepeat && (await this.hasOnTimeClosedLoan(userId));

    const blacklist = await this._isBlacklisted(profile);
    if (blacklist) {
      return this._deny('BLACKLISTED', 'Your account is not eligible for a new loan. Please contact support.', {
        checks,
        blacklistReason: blacklist.reason,
      });
    }

    if (profile?.credit_risk_status === 'blocked') {
      return this._deny(
        'CREDIT_BLOCKED',
        profile.reloan_block_reason ||
          'Your account is not eligible for a new loan at this time.',
        { checks, coolOffUntil: profile.reloan_blocked_until }
      );
    }

    if (profile?.eligible_for_reloan === 0) {
      return this._deny(
        'RELOAN_DISABLED',
        profile.reloan_block_reason || 'You are not eligible for a new loan application.',
        { checks, coolOffUntil: profile.reloan_blocked_until }
      );
    }

    if (profile?.reloan_blocked_until) {
      const until = new Date(profile.reloan_blocked_until);
      if (until > new Date()) {
        return this._deny(
          'COOL_OFF',
          `You can apply again after ${formatDateForUser(until)}.${profile.reloan_block_reason ? ` Reason: ${profile.reloan_block_reason}` : ''}`,
          { checks, coolOffUntil: until, code: 'COOL_OFF' }
        );
      }
    }

    if (defaultedLoan) {
      checks.push({ rule: 'INTERNAL_DEFAULT', pass: false });
      return this._deny(
        'INTERNAL_DEFAULT',
        'You have a defaulted loan with us. New applications are not allowed until the account is regularized.',
        { checks, loanId: defaultedLoan.id }
      );
    }

    const { fetchActiveApplication } = require('../../../../utils/loan/loanQueryHelpers');
    const activeApp = await fetchActiveApplication(userId, { attachDueDate: false });
    if (activeApp?.application_status === 'disbursed') {
      checks.push({ rule: 'ACTIVE_LOAN', pass: false });
      return this._deny(
        'ACTIVE_LOAN',
        'You have an active loan. Please complete repayment before applying for a new one.',
        { checks, loanId: activeApp.id }
      );
    }

    const internalOverdue = await db.query(
      `SELECT COUNT(*) AS overdue_count
       FROM ${TABLES.REPAYMENTS} r
       INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = r.loan_application_id
       WHERE la.user_id = ?
         AND la.application_status = 'disbursed'
         AND r.status = 'pending'
         AND r.due_date < CURDATE()`,
      [userId]
    );
    if (Number(internalOverdue?.overdue_count || 0) > 0) {
      checks.push({ rule: 'INTERNAL_OVERDUE', pass: false });
      return this._deny(
        'INTERNAL_OVERDUE',
        'You have overdue repayments on your active loan. Please clear them before applying again.',
        { checks }
      );
    }

    const recentSettlement = await db.query(
      `SELECT sr.id
       FROM tbl_settlement_requests sr
       INNER JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = sr.loan_application_id
       WHERE sr.user_id = ? AND sr.status = 'settlement_paid'
         AND la.application_status <> 'settlement_closed'
       ORDER BY sr.id DESC LIMIT 1`,
      [userId]
    );
    if (recentSettlement) {
      checks.push({ rule: 'INTERNAL_SETTLEMENT', pass: false });
      return this._deny('INTERNAL_SETTLEMENT', SETTLEMENT_CLOSED_MESSAGE, { checks });
    }

    const recentTerminal = await db.select(
      TABLES.LOAN_APPLICATIONS,
      'id, created_at, status_updated_at, updated_at, rejected_at, rejection_reason, application_status',
      `user_id = ? AND application_status IN ('rejected', 'cancelled', 'offer_rejected')
       AND COALESCE(rejected_at, status_updated_at, updated_at, created_at) >= DATE_SUB(NOW(), INTERVAL ? DAY)
       ORDER BY id DESC LIMIT 1`,
      [userId, POLICY.REJECT_COOL_OFF_DAYS]
    );
    if (recentTerminal) {
      const basisDate =
        recentTerminal.rejected_at ||
        recentTerminal.status_updated_at ||
        recentTerminal.updated_at ||
        recentTerminal.created_at;
      const until = addDays(basisDate, POLICY.REJECT_COOL_OFF_DAYS);
      checks.push({ rule: 'REJECT_COOL_OFF', pass: false });
      const actionMsg = recentTerminal.application_status === 'cancelled' ? 'cancelled' : 'declined';
      return this._deny(
        'REJECT_COOL_OFF',
        `Your last application was ${actionMsg}. You can apply again after ${formatDateForUser(until)}.`,
        { checks, coolOffUntil: until }
      );
    }

    // Repeat customer whose last loan closed normally: bureau is reviewed by credit after submit
    const bureauChecksWaived = isRepeat && (await this._hasNormallyClosedLoan(userId));

    if (bureauChecksWaived) {
      checks.push({ rule: 'BUREAU_CHECKS', pass: true, waived: 'REPEAT_CLOSED_LOAN' });
    } else if (cibil) {
      const reportDate = cibil.report_date || cibil.created_at;
      if (reportDate) {
        const ageDays = Math.floor((Date.now() - new Date(reportDate).getTime()) / (86400000));
        if (ageDays > POLICY.CIBIL_MAX_AGE_DAYS) {
          checks.push({ rule: 'CIBIL_STALE', pass: false, ageDays });
          return this._deny(
            'CIBIL_STALE',
            'Your credit report has expired. Our team will refresh your CIBIL before you can apply again.',
            { checks }
          );
        }
      }

      const score = cibil.cibil_score != null ? parseInt(cibil.cibil_score, 10) : null;
      // On-time closed loan → skip CIBIL score floor for smooth reloan
      if (score != null) {
        if (cleanOnTimeRepeat) {
          checks.push({
            rule: 'LOW_CIBIL',
            pass: true,
            waived: 'ON_TIME_CLOSE',
            score,
            minScore: POLICY.MIN_CIBIL_REPEAT,
          });
        } else {
          const minScore = isRepeat ? POLICY.MIN_CIBIL_REPEAT : POLICY.MIN_CIBIL_FIRST_TIME;
          if (score < minScore) {
            checks.push({ rule: 'LOW_CIBIL', pass: false, score, minScore });
            return this._deny(
              'LOW_CIBIL',
              `Your CIBIL score (${score}) is below our minimum (${minScore}) for ${isRepeat ? 'repeat' : 'new'} customers.`,
              { checks, cibilScore: score }
            );
          }
        }
      }

      if (parseInt(cibil.settlements_count || 0, 10) > 0) {
        checks.push({ rule: 'BUREAU_SETTLEMENT', pass: false });
        return this._deny(
          'BUREAU_SETTLEMENT',
          'Your credit report shows a past settlement with another lender. We cannot offer a new loan at this time.',
          { checks }
        );
      }

      if (parseInt(cibil.defaults_count || 0, 10) > 0) {
        checks.push({ rule: 'BUREAU_DEFAULT', pass: false });
        return this._deny(
          'BUREAU_DEFAULT',
          'Your credit report shows a default. New loan applications are not available.',
          { checks }
        );
      }

      const overdue = parseFloat(cibil.total_overdue_amount || 0);
      if (overdue > POLICY.MAX_BUREAU_OVERDUE_AMOUNT) {
        if (cleanOnTimeRepeat) {
          checks.push({
            rule: 'BUREAU_OVERDUE',
            pass: true,
            waived: 'ON_TIME_CLOSE',
            overdue,
          });
        } else {
          checks.push({ rule: 'BUREAU_OVERDUE', pass: false, overdue });
          return this._deny(
            'BUREAU_OVERDUE',
            'Your credit report shows high overdue amounts. Please clear dues and try later.',
            { checks }
          );
        }
      }

      const dpd = parseInt(cibil.days_past_due || 0, 10);
      if (dpd > POLICY.MAX_BUREAU_DPD) {
        if (cleanOnTimeRepeat) {
          checks.push({
            rule: 'BUREAU_DPD',
            pass: true,
            waived: 'ON_TIME_CLOSE',
            dpd,
          });
        } else {
          // Soft rule: application proceeds; credit team reviews the delay after submit
          checks.push({ rule: 'BUREAU_DPD', pass: false, soft: true, dpd });
          warnings.push({
            code: 'BUREAU_DPD',
            dpd,
            maxDpd: POLICY.MAX_BUREAU_DPD,
            message: `Credit report shows a payment delayed by ${dpd} days.`,
          });
        }
      }
    } else if (!isRepeat) {
      checks.push({ rule: 'NO_CIBIL', pass: true, note: 'NTC — may proceed to BRE' });
    }

    return {
      allowed: true,
      code: 'ELIGIBLE',
      userMessage: 'Eligible to apply subject to verification and credit decision.',
      checks,
      warnings,
      isRepeat,
      cleanOnTimeRepeat: Boolean(cleanOnTimeRepeat),
      bureauChecksWaived,
      cibilScore: cibil?.cibil_score ?? null,
      policy: this.getPolicy(),
    };
  }

  _deny(code, userMessage, extra = {}) {
    return {
      allowed: false,
      code,
      userMessage,
      checks: extra.checks || [],
      coolOffUntil: extra.coolOffUntil || null,
      ...extra,
    };
  }

  async assertCanApply(userId) {
    const result = await this.evaluateReloanEligibility(userId);
    if (!result.allowed) {
      const err = new Error(result.userMessage);
      err.code = result.code;
      err.creditPolicy = result;
      throw err;
    }
    return result;
  }

  async applyProfileBlock(userId, { until, reason, riskStatus = 'greylist', eligibleForReloan = 0 }) {
    await db.update(
      TABLES.USER_PROFILES,
      {
        credit_risk_status: riskStatus,
        reloan_blocked_until: until,
        reloan_block_reason: reason,
        eligible_for_reloan: eligibleForReloan ? 1 : 0,
        updated_at: getDbTimestamp(),
      },
      'user_id = ?',
      [userId]
    );
  }

  async addInternalBlacklist(profile, reason, adminId = null) {
    if (!profile?.pancard && !profile?.mobile) return;
    const existing = await this._isBlacklisted(profile);
    if (existing) return;

    try {
      await db.insert(TABLES.BLACKLISTED_CUSTOMERS, {
        pan_card: profile.pancard || '',
        mobile: profile.mobile || '',
        reason: reason || 'Auto-blocked by credit policy',
        blacklisted_by: adminId || null,
        blacklisted_at: new Date(),
      });

      // Sync to Redis Bloom Filter / Set Cache
      try {
        const pan = profile.pancard && typeof profile.pancard === 'string' ? profile.pancard.trim().toUpperCase() : null;
        const mob = profile.mobile ? normalizeIndianMobile(profile.mobile) : null;
        if (pan) await bloomFilterAdvanced.add(bloomFilterAdvanced.keys.BLACKLIST_PAN, pan);
        if (mob) await bloomFilterAdvanced.add(bloomFilterAdvanced.keys.BLACKLIST_MOBILE, mob);
      } catch (bfErr) {
        console.error('[CreditPolicy:Cache] Failed to add to Bloom cache:', bfErr.message);
      }
    } catch (e) {
      if (!String(e.message || '').includes('Duplicate')) {
        console.warn('[CreditPolicy] Blacklist insert:', e.message);
      }
    }
  }

  /**
   * After settlement payment recorded
   */
  async applySettlementBlock(userId, { originalDue, proposedAmount, settleId, adminId }) {
    const POLICY = await this.getPolicy();
    const original = parseFloat(originalDue || 0);
    const proposed = parseFloat(proposedAmount || 0);
    const waiverPct = original > 0 ? ((original - proposed) / original) * 100 : 0;
    const reason = `Settlement #${settleId} closed (${Math.round(waiverPct)}% waiver). A new loan or reloan is not available.`;

    const profile = await this._getProfile(userId);
    await this.applyProfileBlock(userId, {
      until: null,
      reason,
      riskStatus: waiverPct >= POLICY.SETTLEMENT_BLACKLIST_WAIVER_PCT ? 'blocked' : 'greylist',
      eligibleForReloan: 0,
    });

    if (waiverPct >= POLICY.SETTLEMENT_BLACKLIST_WAIVER_PCT && profile) {
      await this.addInternalBlacklist(
        profile,
        `Auto: high waiver settlement #${settleId} (${Math.round(waiverPct)}%)`,
        adminId
      );
    }

    await this._notifyCreditBlock(userId, {
      title: 'Loan application paused',
      message: reason,
      coolOffUntil: null,
      eventCode: 'SETTLEMENT',
    });

    return { until: null, waiverPct, reason };
  }

  /**
   * When loan marked defaulted (admin)
   */
  async applyDefaultBlock(userId, loanApplicationId, adminId = null) {
    const POLICY = await this.getPolicy();
    const until = addMonths(new Date(), POLICY.DEFAULT_COOL_OFF_MONTHS);
    const reason = `Loan #${loanApplicationId} marked defaulted. Contact collections.`;
    const profile = await this._getProfile(userId);

    await this.applyProfileBlock(userId, {
      until,
      reason,
      riskStatus: 'blocked',
      eligibleForReloan: 0,
    });

    if (profile) {
      await this.addInternalBlacklist(
        profile,
        `Auto: defaulted loan #${loanApplicationId}`,
        adminId
      );
    }

    await this._notifyCreditBlock(userId, {
      title: 'Account restricted — defaulted loan',
      message: reason,
      coolOffUntil: until,
      eventCode: 'DEFAULT',
    });

    return { until, reason };
  }

  async getAdminUserCreditView(userId) {
    const profile = await this._getProfile(userId);
    const cibil = await this._getLatestCibil(userId);
    const blacklist = profile ? await this._isBlacklisted(profile) : null;
    const evaluation = await this.evaluateReloanEligibility(userId);
    const policy = await this.getPolicy();

    return {
      profile: {
        credit_risk_status: profile?.credit_risk_status,
        reloan_blocked_until: profile?.reloan_blocked_until,
        reloan_block_reason: profile?.reloan_block_reason,
        eligible_for_reloan: profile?.eligible_for_reloan,
      },
      cibil: cibil
        ? {
            score: cibil.cibil_score,
            settlements_count: cibil.settlements_count,
            defaults_count: cibil.defaults_count,
            report_date: cibil.report_date || cibil.created_at,
          }
        : null,
      blacklisted: Boolean(blacklist),
      blacklistReason: blacklist?.reason,
      evaluation,
      policy,
    };
  }

  async adminClearCoolOff(userId, adminId, note = '') {
    const profile = await this._getProfile(userId);
    if (!profile) throw new Error('User profile not found');
    await this._assertSettlementAllowsNewLoan(userId);

    await db.update(
      TABLES.USER_PROFILES,
      {
        reloan_blocked_until: null,
        reloan_block_reason: note
          ? `Admin cleared cool-off: ${note}`
          : 'Admin cleared cool-off',
        credit_risk_status: profile.credit_risk_status === 'blocked' ? 'blocked' : 'clear',
        eligible_for_reloan: profile.credit_risk_status === 'blocked' ? 0 : 1,
        updated_at: getDbTimestamp(),
      },
      'user_id = ?',
      [userId]
    );

    return this.getAdminUserCreditView(userId);
  }

  async adminRestoreEligibility(userId, adminId, note = '', options = {}) {
    const profile = await this._getProfile(userId);
    if (!profile) throw new Error('User profile not found');
    await this._assertSettlementAllowsNewLoan(userId);

    const wasExpired =
      profile.reloan_blocked_until && new Date(profile.reloan_blocked_until) <= new Date();

    await db.update(
      TABLES.USER_PROFILES,
      {
        credit_risk_status: 'clear',
        reloan_blocked_until: null,
        reloan_block_reason: note || null,
        eligible_for_reloan: 1,
        updated_at: getDbTimestamp(),
      },
      'user_id = ?',
      [userId]
    );

    if (options.notifyCoolOffEnd || wasExpired) {
      await this._notifyCoolOffEnded(userId);
    }

    return this.getAdminUserCreditView(userId);
  }

  /**
   * Daily job: restore users whose cool-off ended + send reminders
   */
  async processDailyCoolOffJobs() {
    const policy = await this.getPolicy();
    const rows = await db.queryAll(
      `SELECT up.user_id, up.reloan_blocked_until, up.credit_risk_status, up.eligible_for_reloan
       FROM ${TABLES.USER_PROFILES} up
       WHERE up.reloan_blocked_until IS NOT NULL
         AND up.reloan_blocked_until <= NOW()
         AND up.credit_risk_status != 'blocked'
         AND up.eligible_for_reloan = 0
         AND NOT EXISTS (
           SELECT 1 FROM ${TABLES.LOAN_APPLICATIONS} la
           WHERE la.user_id = up.user_id
             AND la.application_status = 'settlement_closed'
         )
       LIMIT 200`
    );

    let restored = 0;
    for (const row of rows) {
      try {
        await this.adminRestoreEligibility(row.user_id, null, 'Cool-off ended', {
          notifyCoolOffEnd: policy.NOTIFY_COOLOFF_END,
        });
        restored += 1;
      } catch (e) {
        console.warn(`[CreditPolicy] Restore user ${row.user_id}:`, e.message);
      }
    }
    return { processed: rows.length, restored };
  }

  /**
   * Payload fields for BRE
   */
  async getBreCreditFlags(userId) {
    const evalResult = await this.evaluateReloanEligibility(userId);
    const cibil = await this._getLatestCibil(userId);
    const defaulted = await db.count(
      TABLES.LOAN_APPLICATIONS,
      'user_id = ? AND application_status = ?',
      [userId, 'defaulted']
    );
    const policy = await this.getPolicy();
    const maxDpd = parseInt(cibil?.days_past_due || 0, 10) || 0;

    return {
      reloan_eligible_flag: evalResult.allowed ? 'Yes' : 'No',
      credit_policy_code: evalResult.code,
      bureau_settlement_flag:
        (cibil?.settlements_count || 0) > 0 && !evalResult.bureauChecksWaived ? 'Yes' : 'No',
      bureau_default_flag:
        (cibil?.defaults_count || 0) > 0 && !evalResult.bureauChecksWaived ? 'Yes' : 'No',
      bureau_dpd_flag: maxDpd > policy.MAX_BUREAU_DPD ? 'Yes' : 'No',
      bureau_max_dpd: maxDpd,
      internal_default_flag: defaulted > 0 ? 'Yes' : 'No',
      credit_blacklist_flag: evalResult.code === 'BLACKLISTED' ? 'Yes' : 'No',
    };
  }
}

module.exports = new CreditPolicyService();
