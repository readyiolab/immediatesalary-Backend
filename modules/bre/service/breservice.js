const db = require('../../../config/database');
const moment = require('moment');
const redis = require('../../../utils/infra/redis');
const { normalizeIndianMobile } = require('../../../utils/common/helpers');
const bloomFilterAdvanced = require('../../../utils/identity/bloomFilterAdvanced');

// ==========================================
// CONSTANTS
// ==========================================
const TABLES = require('../../../config/tables');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');

const DECISION = {
  AUTO_APPROVED: 'auto_approved',
  MANUAL_REVIEW: 'manual_review',
  AUTO_REJECTED: 'auto_rejected'
};

const MANUAL_DECISION = {
  APPROVED: 'approved',
  REJECTED: 'rejected',
  PENDING: 'pending'
};

const RULE_TYPE = {
  ELIGIBILITY: 'eligibility',
  APPROVAL: 'approval',
  AMOUNT_LIMIT: 'amount_limit',
  TENURE_LIMIT: 'tenure_limit',
  RISK_ASSESSMENT: 'risk_assessment'
};

const FAILURE_ACTION = {
  REJECT: 'reject',
  MANUAL_REVIEW: 'manual_review',
  WARNING: 'warning'
};

const BRE_APP_DATA_CACHE_TTL_SEC = 300;
const BRE_LOAN_HISTORY_LIMIT = 25;
/** Minimum seconds between admin RE-RUNs per application (override with BRE_ADMIN_COOLDOWN_SEC) */
const ADMIN_BRE_COOLDOWN_SEC = Number(process.env.BRE_ADMIN_COOLDOWN_SEC) || 60;
/** In-process lock: one full BRE run per application at a time (per PM2 worker) */
const BRE_RUN_LOCKS = new Map();

const BRE_PROFILE_COLUMNS =
  'user_id, pancard, pancard_verified, full_name, dob, gender, personal_email, personal_email_verified, office_email, office_email_verified, mobile, employment_type, company_name, company_type, current_job_joining_date, work_experience_start_date, total_work_experience_months, net_monthly_income, salary_mode, pincode, state, city, residence_since_months, eligibility_status';

const BRE_LOAN_HISTORY_SELECT = `
  la.id, la.application_status, la.created_at, la.principal_amount, la.tenure_days,
  la.recommended_loan_amount, la.recommended_loan_tenure, la.final_fodr_percentage,
  COALESCE(
    MAX(
      CASE
        WHEN r.status = 'pending' AND r.due_date < CURDATE()
        THEN DATEDIFF(CURDATE(), r.due_date)
        ELSE 0
      END
    ), 0
  ) AS max_dpd_days`;

// ==========================================
// HELPER FUNCTIONS
// ==========================================

/**
 * Calculate applicant age from DOB
 */
function calculateAge(dob) {
  return moment().diff(moment(dob), 'years');
}

/**
 * Calculate job vintage in months
 */
function calculateJobVintage(joiningDate) {
  if (!joiningDate) return 0;
  return moment().diff(moment(joiningDate), 'months');
}

/**
 * Calculate total experience in years
 */
function calculateTotalExperience(experienceStartDate) {
  if (!experienceStartDate) return 0;
  return moment().diff(moment(experienceStartDate), 'years', true);
}

/**
 * Parse expected value based on value type
 */
function parseExpectedValue(expectedValue, valueType) {
  if (!expectedValue) return null;

  try {
    // If it looks like a JSON object or array, try parsing it regardless of valueType
    // This is common for BETWEEN operator which uses JSON ranges like {"min": 24, "max": 58}
    if (typeof expectedValue === 'string' && (expectedValue.trim().startsWith('{') || expectedValue.trim().startsWith('['))) {
      try {
        return JSON.parse(expectedValue);
      } catch (e) { /* fallback to type-specific parsing */ }
    }

    switch (valueType) {
      case 'number':
        return parseFloat(expectedValue);

      case 'boolean':
        return expectedValue === 'true' || expectedValue === true || expectedValue === 1;

      case 'array':
      case 'json':
        return typeof expectedValue === 'string' ? JSON.parse(expectedValue) : expectedValue;

      case 'date':
        return moment(expectedValue);

      default:
        return expectedValue;
    }
  } catch (error) {
    console.error('Error parsing expected value:', error);
    return expectedValue;
  }
}

/**
 * Evaluate a single rule condition
 */
function evaluateCondition(actualValue, operator, expectedValue, valueType) {
  // Parse expected value
  const expected = parseExpectedValue(expectedValue, valueType);

  // Handle null/undefined checks
  if (operator === 'IS_NULL') {
    return actualValue === null || actualValue === undefined;
  }
  if (operator === 'IS_NOT_NULL') {
    return actualValue !== null && actualValue !== undefined;
  }

  // If actual value is null/undefined and operator is not null-related
  if (actualValue === null || actualValue === undefined) {
    return false;
  }

  // Convert actual value to appropriate type
  let actual = actualValue;
  if (valueType === 'number') {
    actual = parseFloat(actualValue);
  } else if (valueType === 'boolean') {
    actual = actualValue === true || actualValue === 1 || actualValue === 'true';
  }

  // Evaluate based on operator
  switch (operator) {
    case '=':
      if (typeof actual === 'string' && typeof expected === 'string') {
        return actual.toLowerCase() === expected.toLowerCase();
      }
      return actual === expected;

    case '!=':
      return actual !== expected;

    case '>':
      return actual > expected;

    case '<':
      return actual < expected;

    case '>=':
      return actual >= expected;

    case '<=':
      return actual <= expected;

    case 'IN':
      if (Array.isArray(expected)) {
        if (typeof actual === 'string') {
          return expected.some(v => String(v).toLowerCase() === actual.toLowerCase());
        }
        return expected.includes(actual);
      }
      return false;

    case 'NOT_IN':
      if (Array.isArray(expected)) {
        if (typeof actual === 'string') {
          return !expected.some(v => String(v).toLowerCase() === actual.toLowerCase());
        }
        return !expected.includes(actual);
      }
      return false;

    case 'BETWEEN':
      // Handle both JSON format {"min": 21, "max": 58} and simple format "21,58"
      if (expected && typeof expected === 'object' && expected.min !== undefined && expected.max !== undefined) {
        return actual >= expected.min && actual <= expected.max;
      } else {
        const rangeSource = typeof expected === 'string' ? expected : String(expected);
        if (rangeSource.includes(',')) {
          const [min, max] = rangeSource.split(',').map(v => parseFloat(v.trim()));
          return actual >= min && actual <= max;
        } else if (Array.isArray(expected) && expected.length === 2) {
          return actual >= expected[0] && actual <= expected[1];
        }
      }
      return false;

    case 'CONTAINS':
      return String(actual).includes(String(expected));

    case 'NOT_CONTAINS':
      return !String(actual).includes(String(expected));

    case 'REGEX':
      const regex = new RegExp(expected);
      return regex.test(String(actual));

    default:
      console.error('Unknown operator:', operator);
      return false;
  }
}

function getFieldValue(fieldName, applicationData) {
  const parts = fieldName.split('.');
  let value = applicationData;

  for (const part of parts) {
    if (value && typeof value === 'object') {
      value = value[part];
    } else {
      return undefined;
    }
  }

  return value;
}

function formatDecisionLabel(decision) {
  const decisionMap = {
    auto_approved: 'Approved automatically',
    manual_review: 'Sent for manual review',
    auto_rejected: 'Rejected automatically'
  };

  return decisionMap[decision] || 'Decision generated';
}

class BREService {
  async getCacheVersion() {
    const version = await redis.get('bre:cache_version');
    return version != null ? String(version) : '0';
  }

  async bumpRulesCacheVersion() {
    try {
      await redis.incr('bre:cache_version');
    } catch (e) {
      await redis.set('bre:cache_version', String(Date.now()), { ex: 86400 * 365 });
    }
  }

  async invalidateApplicationDataCache(userId, applicationId = null) {
    if (!userId) return;
    const key = `bre:appdata:${userId}:${applicationId || 0}`;
    try {
      await redis.del(key);
    } catch (e) {
      console.warn('[BRE] Failed to invalidate app data cache:', e.message);
    }
  }

  async tableExists(tableName) {
    const cacheKey = `bre:table_exists:${tableName}`;
    const cached = await redis.get(cacheKey);
    if (cached) return cached === 'true';

    try {
      // Use queryAll to get an array, more predictable than query() which might return a single row or undefined
      const results = await db.queryAll(
        `SELECT COUNT(*) as count
         FROM information_schema.tables
         WHERE table_schema = DATABASE() AND table_name = ?`,
        [tableName]
      );

      const exists = results && results.length > 0 && Number(results[0].count || 0) > 0;

      // Only cache for 24h if it exists. If it doesn't, cache for shorter (10 min) 
      // in case a migration is about to run.
      await redis.set(cacheKey, exists ? 'true' : 'false', { ex: exists ? 86400 : 600 });
      return exists;
    } catch (e) {
      console.error(`[BRE] tableExists check for ${tableName} failed:`, e.message);
      return false;
    }
  }

  async getDefaultPolicyId(ruleType = null) {
    const policyTablesAvailable = await this.tableExists(TABLES.BRE_POLICIES) && await this.tableExists(TABLES.BRE_POLICY_RULES);
    if (!policyTablesAvailable) return null;

    let where = 'is_active = 1 AND status = ?';
    const params = ['published'];

    if (ruleType) {
      where += ' AND (rule_type = ? OR rule_type IS NULL)';
      params.push(ruleType);
    }

    const version = await this.getCacheVersion();
    const cacheKey = `bre:policy:default:${version}:${ruleType || 'all'}`;
    const cached = await redis.get(cacheKey);
    if (cached) return typeof cached === 'string' ? JSON.parse(cached) : cached;

    let policy = await db.select(TABLES.BRE_POLICIES, '*', `${where} AND is_default = 1`, params);
    if (!policy) {
      policy = await db.select(TABLES.BRE_POLICIES, '*', where, params);
    }

    if (policy) {
      await redis.set(cacheKey, JSON.stringify(policy.id), { ex: 3600 });
    }
    return policy?.id || null;
  }

  async getPolicyDefinition(policyId = null, ruleType = null) {
    const policyTablesAvailable = await this.tableExists(TABLES.BRE_POLICIES) && await this.tableExists(TABLES.BRE_POLICY_RULES);
    if (!policyTablesAvailable) return null;

    const effectivePolicyId = policyId || await this.getDefaultPolicyId(ruleType);
    if (!effectivePolicyId) return null;

    const version = await this.getCacheVersion();
    const cacheKey = `bre:policy:def:${version}:${effectivePolicyId}`;
    const cached = await redis.get(cacheKey);
    if (cached) return typeof cached === 'string' ? JSON.parse(cached) : cached;

    const policy = await db.select(TABLES.BRE_POLICIES, '*', 'id = ?', [effectivePolicyId]);
    if (!policy) return null;

    const result = {
      ...policy,
      rule_tree: policy.rule_tree ? JSON.parse(policy.rule_tree) : null,
    };

    await redis.set(cacheKey, JSON.stringify(result), { ex: 3600 });
    return result;
  }

  evaluatePolicyTree(node, resultsByRuleId) {
    if (!node) {
      return { passed: true, type: 'empty', label: 'Empty policy node' };
    }

    if (node.type === 'rule') {
      const result = resultsByRuleId.get(Number(node.rule_id));
      const passed = Boolean(result && (result.status === 'passed' || result.status === 'skipped'));

      return {
        type: 'rule',
        rule_id: Number(node.rule_id),
        passed,
        label: result?.rule_name || `Rule ${node.rule_id}`,
        rule_code: result?.rule_code || null,
        status: result?.status || 'missing',
        message: result?.message || 'Rule not found in evaluated results',
        failure_action: result?.failure_action || null,
      };
    }

    if (node.type === 'group') {
      const children = Array.isArray(node.children) ? node.children : [];
      const operator = String(node.operator || 'AND').toUpperCase();
      const evaluations = children.map(child => this.evaluatePolicyTree(child, resultsByRuleId));
      const passed = evaluations.length === 0
        ? true
        : operator === 'OR'
          ? evaluations.some(item => item.passed)
          : evaluations.every(item => item.passed);

      return {
        type: 'group',
        operator,
        passed,
        label: `${operator} group`,
        children: evaluations,
      };
    }

    return { passed: true, type: 'unknown', label: 'Unknown policy node' };
  }

  buildDecisionFromResults(results, treePassed = false, treeActive = false, treeTrace = null) {
    const totalRules = results.length;
    const passedRules = results.filter(r => r.status === 'passed').length;
    const failedRules = results.filter(r => r.status === 'failed').length;
    const warningRules = results.filter(r => r.status === 'failed' && r.failure_action === FAILURE_ACTION.WARNING).length;
    const skippedRules = results.filter(r => r.status === 'skipped').length;

    let overallDecision = DECISION.AUTO_APPROVED;
    let requiresManualReview = false;
    let manualReviewReason = '';

    const criticalFailures = results.filter(r =>
      r.status === 'failed' &&
      r.is_mandatory &&
      r.failure_action === FAILURE_ACTION.REJECT
    );

    const manualReviewFailures = results.filter(r =>
      r.status === 'failed' &&
      (r.failure_action === FAILURE_ACTION.MANUAL_REVIEW || (r.is_mandatory && r.failure_action !== FAILURE_ACTION.WARNING))
    );

    // Critical mandatory rejects always win — policy tree must not override them.
    if (criticalFailures.length > 0) {
      overallDecision = DECISION.AUTO_REJECTED;
      manualReviewReason = criticalFailures.map(r => r.message).join('; ');
    } else if (treeActive && treePassed) {
      overallDecision = DECISION.AUTO_APPROVED;
    } else if (manualReviewFailures.length > 0 || (treeActive && !treePassed)) {
      overallDecision = DECISION.MANUAL_REVIEW;
      requiresManualReview = true;
      manualReviewReason = manualReviewFailures.length > 0
        ? manualReviewFailures.map(r => r.message).join('; ')
        : 'Policy group conditions did not pass.';
    }

    const mandatoryRules = results.filter(r => r.is_mandatory && r.status !== 'skipped');
    const mandatoryPassed = mandatoryRules.filter(r => r.status === 'passed').length;
    const approvalScore = mandatoryRules.length > 0
      ? (mandatoryPassed / mandatoryRules.length) * 100
      : 100;
    const riskScore = 100 - approvalScore;

    return {
      overall_decision: overallDecision,
      requires_manual_review: requiresManualReview,
      manual_review_reason: manualReviewReason,
      total_rules_evaluated: totalRules,
      rules_passed: passedRules,
      rules_failed: failedRules,
      rules_warning: warningRules,
      rules_skipped: skippedRules,
      approval_score: parseFloat(approvalScore.toFixed(2)),
      risk_score: parseFloat(riskScore.toFixed(2)),
      evaluation_results: results,
      failed_rules: results
        .filter(r => r.status === 'failed')
        .map(r => ({
          rule_code: r.rule_code,
          rule_name: r.rule_name,
          message: r.message,
          failure_action: r.failure_action
        })),
      bre_skipped: false,
      tree_passed: treePassed,
      tree_trace: treeTrace,
    };
  }

  buildEvaluationExplanation(evaluation) {
    const failedRules = Array.isArray(evaluation?.failed_rules) ? evaluation.failed_rules : [];
    const topReasons = failedRules
      .slice(0, 3)
      .map((rule) => rule.rule_name || rule.rule_code || rule.message)
      .filter(Boolean);

    const summaryParts = [formatDecisionLabel(evaluation?.overall_decision)];
    if (topReasons.length > 0) {
      summaryParts.push(`because ${topReasons.join(', ')} failed`);
    }
    if (evaluation?.tree_trace) {
      summaryParts.push(`and the policy tree ${evaluation.tree_passed ? 'passed' : 'did not pass'}`);
    }

    const reasons = [
      evaluation?.manual_review_reason || null,
      ...failedRules.slice(0, 3).map((rule) => rule.message).filter(Boolean)
    ].filter(Boolean);

    let nextStep = 'No follow-up action is required.';
    if (evaluation?.overall_decision === DECISION.MANUAL_REVIEW) {
      nextStep = 'Review the failed rules and confirm whether to approve, reject, or request more documents.';
    } else if (evaluation?.overall_decision === DECISION.AUTO_REJECTED) {
      nextStep = 'Check whether the failed reject rules are correct before proceeding with this application.';
    }

    return {
      title: formatDecisionLabel(evaluation?.overall_decision),
      summary: `${summaryParts.join(' ')}.`,
      reasons: reasons.slice(0, 4),
      next_step: nextStep
    };
  }

  attachExplanation(evaluation) {
    if (!evaluation || typeof evaluation !== 'object') {
      return evaluation;
    }

    return {
      ...evaluation,
      explanation: this.buildEvaluationExplanation(evaluation)
    };
  }

  async getActiveRules(ruleType = null, policyId = null) {
    const policyTablesAvailable = await this.tableExists(TABLES.BRE_POLICIES) && await this.tableExists(TABLES.BRE_POLICY_RULES);
    const effectivePolicyId = policyId || await this.getDefaultPolicyId(ruleType);

    const version = await this.getCacheVersion();
    const cacheKey = `bre:rules:${version}:${effectivePolicyId || 'default'}:${ruleType || 'all'}`;
    const cached = await redis.get(cacheKey);
    if (cached) return typeof cached === 'string' ? JSON.parse(cached) : cached;

    if (policyTablesAvailable && effectivePolicyId) {
      let where = 'pr.policy_id = ? AND pr.is_active = 1 AND r.is_active = 1 AND c.is_active = 1';
      const params = [effectivePolicyId];

      if (ruleType) {
        where += ' AND r.rule_type = ?';
        params.push(ruleType);
      }

      const query = `
        SELECT
          r.*,
          c.category_name,
          c.category_description,
          pr.policy_id,
          COALESCE(pr.priority_override, r.priority) as effective_priority
        FROM ${TABLES.BRE_POLICY_RULES} pr
        JOIN ${TABLES.BRE_RULES} r ON pr.rule_id = r.id
        JOIN ${TABLES.BRE_CATEGORIES} c ON r.category_id = c.id
        WHERE ${where}
        ORDER BY COALESCE(pr.priority_override, r.priority) ASC, r.id ASC
      `;

      const policyRules = await db.queryAll(query, params);
      if (policyRules) {
        await redis.set(cacheKey, JSON.stringify(policyRules), { ex: 3600 });
      }
      return policyRules;
    }

    // Default strategy if policies aren't used
    let where = 'r.is_active = 1 AND c.is_active = 1';
    const params = [];

    if (ruleType) {
      where += ' AND r.rule_type = ?';
      params.push(ruleType);
    }

    const query = `
      SELECT 
        r.*,
        c.category_name,
        c.category_description
      FROM ${TABLES.BRE_RULES} r
      JOIN ${TABLES.BRE_CATEGORIES} c ON r.category_id = c.id
      WHERE ${where}
      ORDER BY r.priority ASC, r.id ASC
    `;

    const result = await db.queryAll(query, params);
    if (result) {
      await redis.set(cacheKey, JSON.stringify(result), { ex: 3600 });
    }
    return result;
  }

  async clearBRECache() {
    try {
      await this.bumpRulesCacheVersion();
      console.log('[BRE] Rules/policy cache version bumped (no KEYS scan)');
      return true;
    } catch (e) {
      console.error('[BRE] Failed to clear cache:', e.message);
      return false;
    }
  }

  /**
   * Accept numeric PK or application_number string (URL/ref style).
   * tbl_bre_evaluations.loan_application_id is an INT FK to loan applications.id.
   */
  async resolveLoanApplicationId(applicationId) {
    if (applicationId == null || applicationId === '') return null;
    try {
      const id = await resolveApplicationRef(applicationId);
      return id != null ? Number(id) : null;
    } catch {
      return null;
    }
  }

  async prepareApplicationData(userId, applicationId = null) {
    let targetUserId = userId;
    const resolvedAppId = await this.resolveLoanApplicationId(applicationId);

    if (!targetUserId && resolvedAppId) {
      const app = await db.select(TABLES.LOAN_APPLICATIONS, 'user_id', 'id = ?', [resolvedAppId]);
      if (app) targetUserId = app.user_id;
    }

    if (!targetUserId) {
      throw new Error('User ID is required for BRE evaluation data preparation.');
    }

    const currentUserId = targetUserId;
    const appDataCacheKey = `bre:appdata:${currentUserId}:${resolvedAppId || 0}`;

    try {
      const cachedPayload = await redis.get(appDataCacheKey);
      if (cachedPayload) {
        return typeof cachedPayload === 'string' ? JSON.parse(cachedPayload) : cachedPayload;
      }
    } catch (cacheReadErr) {
      console.warn('[BRE] App data cache read failed:', cacheReadErr.message);
    }

    const schemaFlags = {
      cibil: await this.tableExists(TABLES.CIBIL_REPORTS),
      citySourcing: await this.tableExists(TABLES.CITY_SOURCING_CONFIG),
      blacklist: await this.tableExists(TABLES.BLACKLISTED_CUSTOMERS),
      blockedLocations: await this.tableExists(TABLES.BLOCKED_LOCATIONS)
    };

    const [
      profile,
      kyc,
      cibil,
      bankDetails,
      referenceCountResult,
      application,
      loanHistory,
      bankStatement
    ] = await Promise.all([
      db.select(TABLES.USER_PROFILES, BRE_PROFILE_COLUMNS, 'user_id = ?', [currentUserId]),
      db.select(
        TABLES.EKYC_VERIFICATIONS,
        'user_id, verification_status, kyc_type, verified_at, aadhaar_number_masked, aadhaar_address',
        'user_id = ?',
        [currentUserId]
      ).catch(() => null),
      schemaFlags.cibil
        ? db.select(
          TABLES.CIBIL_REPORTS,
          'cibil_score, total_overdue_amount, overdue_accounts, inquiries_last_30_days, created_at',
          'user_id = ? ORDER BY created_at DESC LIMIT 1',
          [currentUserId]
        ).catch(() => null)
        : Promise.resolve(null),
      db.select(
        TABLES.DISBURSAL_BANK_DETAILS,
        'user_id, is_verified, is_manual_verified, penny_drop_status, ifsc_code',
        'user_id = ? AND is_primary = 1',
        [currentUserId]
      ).catch(() => null),
      db.queryAll(`SELECT COUNT(*) as count FROM ${TABLES.REFERENCE_DETAILS} WHERE user_id = ?`, [currentUserId]).catch(() => [{ count: 0 }]),
      applicationId
        ? db.select(
          TABLES.LOAN_APPLICATIONS,
          'id, user_id, principal_amount, tenure_days, recommended_loan_amount, recommended_loan_tenure, final_fodr_percentage',
          'id = ?',
          [resolvedAppId]
        ).catch(() => null)
        : Promise.resolve(null),
      db.queryAll(
        `SELECT ${BRE_LOAN_HISTORY_SELECT}
         FROM ${TABLES.LOAN_APPLICATIONS} la
         LEFT JOIN ${TABLES.REPAYMENTS} r ON r.loan_application_id = la.id
         WHERE la.user_id = ? AND la.id != ?
         GROUP BY la.id
         ORDER BY la.created_at DESC
         LIMIT ${BRE_LOAN_HISTORY_LIMIT}`,
        [currentUserId, resolvedAppId || 0]
      ).catch(() => []),
      db.select(
        TABLES.BANK_STATEMENTS,
        'average_balance, fraud_score, account_aggregator_data, account_aggregator_no, account_aggregator_ifsc',
        'user_id = ? ORDER BY created_at DESC LIMIT 1',
        [currentUserId]
      ).catch(() => null)
    ]);

    const referenceCount = referenceCountResult[0]?.count || 0;

    // Second wave of parallel fetches that depend on profile
    let citySourcing = null;
    let isBlacklisted = false;
    let blacklistReason = null;
    let dedupeCount = 0;
    let panVariationCount = 0;
    let isPincodeBlacklisted = false;
    let isStateBlocked = false;
    let isCityServiceable = true;
    let isPincodeServiceable = true;
    let blockedLocationReason = null;

    if (profile) {
      const [
        citySourcingRes,
        blacklistRes,
        dedupeRes,
        variationsRes,
        blockedStateRes,
        blockedPincodeRes
      ] = await Promise.all([
        (profile.city && schemaFlags.citySourcing)
          ? db.select(TABLES.CITY_SOURCING_CONFIG, 'city_category, is_serviceable, is_trial_sourcing', 'LOWER(city_name) = LOWER(?)', [profile.city]).catch(() => null)
          : Promise.resolve(null),
        (profile.pancard && schemaFlags.blacklist)
          ? (async () => {
              try {
                const pancard = profile.pancard ? profile.pancard.trim().toUpperCase() : null;
                const mobile = profile.mobile ? normalizeIndianMobile(profile.mobile) : null;
                let isPanBlacklisted = false;
                let isMobileBlacklisted = false;

                if (pancard) {
                  isPanBlacklisted = await bloomFilterAdvanced.exists(bloomFilterAdvanced.keys.BLACKLIST_PAN, pancard);
                }
                if (mobile) {
                  isMobileBlacklisted = await bloomFilterAdvanced.exists(bloomFilterAdvanced.keys.BLACKLIST_MOBILE, mobile);
                }

                // If both are definitely false, bypass database select entirely
                if (!isPanBlacklisted && !isMobileBlacklisted) {
                  return null;
                }
              } catch (bfErr) {
                console.error('[BRE:Cache] Bloom filter check failed:', bfErr.message);
              }

              return db.select(
                TABLES.BLACKLISTED_CUSTOMERS,
                'reason',
                '(pan_card = ? AND pan_card != "") OR (mobile = ? AND mobile != "") LIMIT 1',
                [profile.pancard ? profile.pancard.trim().toUpperCase() : '', profile.mobile ? normalizeIndianMobile(profile.mobile) : '']
              ).catch(() => null);
            })()
          : Promise.resolve(null),
        profile.pancard
          ? db.query(
            `SELECT COUNT(*) AS count
             FROM ${TABLES.LOAN_APPLICATIONS} a
             INNER JOIN ${TABLES.USER_PROFILES} p ON a.user_id = p.user_id
             WHERE p.pancard = ? AND a.id != ?`,
            [profile.pancard, resolvedAppId || 0]
          ).catch(() => ({ count: 0 }))
          : Promise.resolve({ count: 0 }),
        profile.pancard
          ? db.query(
            `SELECT COUNT(DISTINCT full_name) AS count
             FROM ${TABLES.USER_PROFILES}
             WHERE pancard = ? AND user_id != ?`,
            [profile.pancard, currentUserId]
          ).catch(() => ({ count: 0 }))
          : Promise.resolve({ count: 0 }),
        (profile.state && schemaFlags.blockedLocations)
          ? db.select(TABLES.BLOCKED_LOCATIONS, 'id, reason', 'block_type = ? AND LOWER(value) = LOWER(?) AND is_active = 1', ['state', profile.state]).catch(() => null)
          : Promise.resolve(null),
        (profile.pincode && schemaFlags.blockedLocations)
          ? db.select(TABLES.BLOCKED_LOCATIONS, 'id, reason', 'block_type = ? AND value = ? AND is_active = 1', ['pincode', profile.pincode]).catch(() => null)
          : Promise.resolve(null)
      ]);

      citySourcing = citySourcingRes;
      if (blacklistRes) {
        isBlacklisted = true;
        blacklistReason = blacklistRes.reason;
      }
      dedupeCount = Number(dedupeRes?.count ?? dedupeRes?.[0]?.count ?? 0);
      panVariationCount = Number(variationsRes?.count ?? variationsRes?.[0]?.count ?? 0);

      if (blockedStateRes) {
        isStateBlocked = true;
        isCityServiceable = false;
        isPincodeServiceable = false;
        blockedLocationReason = blockedStateRes.reason || `State ${profile.state} is blocked`;
      } else if (blockedPincodeRes) {
        isPincodeBlacklisted = true;
        isPincodeServiceable = false;
        blockedLocationReason = blockedPincodeRes.reason || `Pincode ${profile.pincode} is blocked`;
      }
    }

    // Calculations
    const applicantAge = profile?.dob ? calculateAge(profile.dob) : 0;
    const currentJobVintageMonths = profile?.current_job_joining_date
      ? calculateJobVintage(profile.current_job_joining_date)
      : 0;
    const totalExperienceYears = profile?.work_experience_start_date
      ? calculateTotalExperience(profile.work_experience_start_date)
      : (profile?.total_work_experience_months
        ? profile.total_work_experience_months / 12
        : 0);

    const activeLoanCount = loanHistory.filter(l =>
      !['disbursed', 'closed', 'rejected', 'cancelled'].includes(l.application_status)
    ).length;

    const hasDefaulted =
      loanHistory.some(l => l.application_status === 'defaulted' || (l.max_dpd_days || 0) > 30);

    let creditFlags = {};
    try {
      const creditPolicyService = require('../../loan/services/credit-policy/creditPolicyService');
      creditFlags = await creditPolicyService.getBreCreditFlags(targetUserId);
    } catch (e) {
      console.warn('[BRE] Credit policy flags:', e.message);
      creditFlags = { reloan_eligible_flag: 'Yes' };
    }

    const lastLoanDpd = loanHistory.length > 0
      ? Math.max(...loanHistory.map(l => l.max_dpd_days || 0))
      : 0;

    const panVerifiedYes =
      profile?.pancard_verified == 1 || profile?.pancard_verified === true;
    const bankVerifiedYes =
      bankDetails?.is_verified == 1 ||
      String(bankDetails?.penny_drop_status || '').toLowerCase() === 'success' ||
      (Array.isArray(bankDetails) &&
        bankDetails.some(
          (b) =>
            b.is_verified == 1 ||
            String(b.penny_drop_status || '').toLowerCase() === 'success'
        ));
    const aadhaarPincode =
      (kyc?.aadhaar_address ? kyc.aadhaar_address.match(/\b\d{6}\b/g)?.pop() : null) ||
      profile?.pincode ||
      null;

    const payload = {
      // Basic Info
      user_id: targetUserId,
      applicant_age: applicantAge,
      pancard: profile?.pancard,
      dob: profile?.dob,
      gender: profile?.gender,
      personal_email: profile?.personal_email,
      personal_email_verified: profile?.personal_email_verified === 1 ? 'Yes' : 'No',
      office_email: profile?.office_email,
      office_email_verified: profile?.office_email_verified === 1 ? 'Yes' : 'No',
      mobile_verified_status: 'Yes', // Assume yes if they reached here, or fetch from tbl_users
      customer_mobile: profile?.mobile,

      // Employment
      applicants_employment: profile?.employment_type,
      applicant_employment: profile?.employment_type,
      company_name: profile?.company_name,
      company_type: profile?.company_type || null,
      current_job_vintage_months: currentJobVintageMonths,
      employment_months: currentJobVintageMonths,
      total_experience_years: totalExperienceYears,

      // Financials
      customer_monthly_income: profile?.net_monthly_income,
      net_monthly_income: profile?.net_monthly_income,
      applicant_salary_mode: profile?.salary_mode || 'BANK',
      salary_mode: profile?.salary_mode || 'BANK',

      // Pincode & Residence
      pincode: profile?.pincode,
      current_city_pincode: profile?.pincode,
      current_residence_pincode: profile?.pincode,
      customer_residence_pincode: profile?.pincode,
      customer_aadhaar_pincode: aadhaarPincode,
      residence_stability: profile?.residence_since_months || 0,
      customer_residence_since_months: profile?.residence_since_months || 0,
      state: profile?.state,
      city: profile?.city,
      current_city_name: profile?.city,
      city_category: citySourcing?.city_category || 'B',
      current_city_sourcing: citySourcing?.is_serviceable ? 'Yes' : 'No',
      current_city_trial_sourcing: citySourcing?.is_trial_sourcing ? 'Yes' : 'No',
      current_pincode_sourcing: isPincodeServiceable ? 'Yes' : 'No',
      is_pincode_blacklisted: isPincodeBlacklisted,
      blacklisted_pincode: isPincodeBlacklisted ? 'Yes' : 'No',
      is_state_blocked: isStateBlocked,
      state_blocked: isStateBlocked ? 'Yes' : 'No',
      blocked_location_reason: blockedLocationReason,

      // KYC & Docs
      customer_digital_ekyc: kyc?.verification_status === 'verified' ? 'Yes' : 'No',
      kyc_verified: kyc?.verification_status === 'verified',
      aadhaar_verified: kyc?.verification_status === 'verified',
      customer_aadhaar: kyc?.aadhaar_number_masked,
      // Keep Yes/No strings for DB BRE rules (do not overwrite with booleans)
      pan_verified: panVerifiedYes ? 'Yes' : 'No',
      pancard_verify: panVerifiedYes ? 'Yes' : 'No',
      pan_ocr_status: panVerifiedYes ? 'Yes' : 'No',
      aadhaar_ocr_status: kyc?.verification_status === 'verified' ? 'Yes' : 'No',

      // Verification Matches
      dob_match: panVerifiedYes ? 'Yes' : 'No',
      name_match: panVerifiedYes ? 'Yes' : 'No',

      // Bank Analysis
      bank_verified: bankVerifiedYes ? 'Yes' : 'No',
      is_manual_bank_verified: 'No',
      bank_statement_uploaded: bankStatement ? 'Yes' : 'No',
      bank_analysis_average_balance: bankStatement?.average_balance || 0,
      bank_analysis_fraud_score: bankStatement?.fraud_score || 0,
      bank_account_aggregator_data: bankStatement?.account_aggregator_data ? 'Yes' : 'No',
      bank_account_aggregator_account_no: bankStatement?.account_aggregator_no,
      bank_account_aggregator_ifsc_code: bankDetails?.ifsc_code || bankStatement?.account_aggregator_ifsc,

      // Bureau
      cibil_score: cibil?.cibil_score || null,
      bureau_score: cibil?.cibil_score || null,
      cibil_overdue_amount: cibil?.total_overdue_amount || 0,
      over_due_accounts: cibil?.overdue_accounts || 0,
      inquiries_last_1_months: cibil?.inquiries_last_30_days || 0,

      // Multi-loan & Repeat
      active_loans_count: activeLoanCount,
      active_loan: activeLoanCount > 0 ? 'Yes' : 'No',
      has_previous_default: hasDefaulted ? 'Yes' : 'No',
      total_previous_loans: loanHistory.length,
      eligible_for_reloan_flag: creditFlags.reloan_eligible_flag || 'No',
      reloan_eligible_flag: creditFlags.reloan_eligible_flag || 'No',
      credit_policy_code: creditFlags.credit_policy_code || 'ELIGIBLE',
      bureau_settlement_flag: creditFlags.bureau_settlement_flag || 'No',
      bureau_default_flag: creditFlags.bureau_default_flag || 'No',
      internal_default_flag: creditFlags.internal_default_flag || 'No',
      credit_blacklist_flag: creditFlags.credit_blacklist_flag || 'No',
      bureau_settlements_count: cibil?.settlements_count || 0,
      bureau_defaults_count: cibil?.defaults_count || 0,

      // Blacklist & Dedupe
      black_list_response: isBlacklisted ? 'Blacklisted' : 'Clear',
      dedupe_match_count: dedupeCount,

      // Application Details & History
      application_id: resolvedAppId || applicationId,
      applied_loan_amount: application?.principal_amount,
      recommended_loan_amount: application?.recommended_loan_amount || application?.principal_amount,
      applied_loan_tenure: application?.tenure_days,
      recommended_loan_tenure: application?.recommended_loan_tenure || application?.tenure_days,
      final_fodr_percentage: application?.final_fodr_percentage || 0,
      last_loan_dpd: lastLoanDpd,
      pan_variation_count: panVariationCount,
      company_age: 1, // Default to 1 if not available
      gst_type: 'N/A', // Default placeholder

      // Reference Data
      customer_reference_data: referenceCount,

      profile, kyc, cibil, application, loan_history: loanHistory, bankStatement, citySourcing, bankDetails, referenceCount,
      is_eligible: profile?.eligibility_status === 'eligible',
      ekyc_verified: ['verified', 'success', 'completed'].includes(
        String(kyc?.verification_status || '').toLowerCase()
      ),
    };

    try {
      await redis.set(appDataCacheKey, JSON.stringify(payload), { ex: BRE_APP_DATA_CACHE_TTL_SEC });
    } catch (cacheWriteErr) {
      console.warn('[BRE] App data cache write failed:', cacheWriteErr.message);
    }

    return payload;
  }

  evaluateRule(rule, applicationData) {
    const { rule_code, rule_name, field_name, operator, value_type, expected_value, conditional_field, conditional_operator, conditional_value, is_mandatory, failure_action, failure_message } = rule;
    try {
      const actualValue = getFieldValue(field_name, applicationData);
      let conditionalPassed = true;
      if (conditional_field) {
        const conditionalActualValue = getFieldValue(conditional_field, applicationData);
        conditionalPassed = evaluateCondition(conditionalActualValue, conditional_operator, conditional_value, value_type);
      }
      if (!conditionalPassed) return { rule_code, rule_name, field_name, status: 'skipped', message: 'Conditional criteria not met - rule skipped', is_mandatory, failure_action: null };
      const passed = evaluateCondition(actualValue, operator, expected_value, value_type);
      return { rule_code, rule_name, field_name, actual_value: actualValue, expected_value, operator, status: passed ? 'passed' : 'failed', message: passed ? 'Rule passed' : failure_message, is_mandatory, failure_action: passed ? null : failure_action };
    } catch (error) {
      return { rule_code, rule_name, field_name, status: 'error', message: `Error: ${error.message}`, is_mandatory, failure_action: FAILURE_ACTION.MANUAL_REVIEW };
    }
  }

  async evaluateApplication(userId, applicationId = null, ruleType = null) {
    const applicationData = await this.prepareApplicationData(userId, applicationId);

    // 🔥 Verification Gating: PAN + Aadhaar/eKYC + bank (incl. manual ops verify)
    // pan_verified / bank_verified are Yes/No strings for DB rules — do not use Boolean()
    // (Boolean('No') === true).
    const isYes = (v) =>
      v === true ||
      v === 1 ||
      String(v || '').toLowerCase() === 'yes' ||
      String(v || '').toLowerCase() === 'true';
    const ekycOk = Boolean(applicationData.ekyc_verified);
    const panOk = isYes(applicationData.pan_verified);
    const bankOk = isYes(applicationData.bank_verified);

    if (!ekycOk || !panOk || !bankOk) {
      const missing = [];
      if (!panOk) missing.push('PAN');
      if (!ekycOk) missing.push('eKYC');
      if (!bankOk) missing.push('Bank Penny Drop');

      return this.attachExplanation({
        overall_decision: DECISION.MANUAL_REVIEW,
        requires_manual_review: true,
        manual_review_reason: `Mandatory verifications missing: ${missing.join(', ')}`,
        total_rules_evaluated: 0,
        rules_passed: 0,
        rules_failed: 0,
        rules_warning: 0,
        rules_skipped: 0,
        approval_score: 0,
        risk_score: 100,
        evaluation_results: [],
        failed_rules: [{
          rule_code: 'VERIFICATION_GATING',
          rule_name: 'Verification Gating',
          message: `Application evaluation blocked until ${missing.join(', ')} are verified.`,
          failure_action: 'manual_review'
        }],
        bre_skipped: true,
        message: 'Gating enabled: Verifications pending'
      });
    }

    const policy = await this.getPolicyDefinition(null, ruleType);
    const rules = await this.getActiveRules(ruleType);

    if (rules.length === 0) {
      return this.attachExplanation({
        overall_decision: DECISION.AUTO_APPROVED,
        requires_manual_review: false,
        manual_review_reason: '',
        total_rules_evaluated: 0,
        rules_passed: 0,
        rules_failed: 0,
        rules_warning: 0,
        rules_skipped: 0,
        approval_score: 100,
        risk_score: 0,
        evaluation_results: [],
        failed_rules: [],
        bre_skipped: true,
        message: 'BRE evaluation skipped - no rules configured'
      });
    }

    // applicationData was already fetched for verification gating above
    const results = rules.map(rule => ({ ...this.evaluateRule(rule, applicationData), rule_id: rule.id }));
    const treeTrace = policy?.rule_tree ? this.evaluatePolicyTree(policy.rule_tree, new Map(results.map(result => [Number(result.rule_id), result]))) : null;
    const treePassed = treeTrace ? treeTrace.passed : false;
    const summary = this.buildDecisionFromResults(results, treePassed, Boolean(policy?.rule_tree), treeTrace);

    return { ...summary, user_id: applicationData.user_id, bre_skipped: false, message: null, policy_id: policy?.id || null };
  }

  async saveEvaluation(userId, applicationId, evaluationResult) {
    try {
      const { overall_decision, requires_manual_review, manual_review_reason, total_rules_evaluated, rules_passed, rules_failed, rules_warning, approval_score, risk_score, evaluation_results, failed_rules } = evaluationResult;
      const resolvedAppId = await this.resolveLoanApplicationId(applicationId);
      if (applicationId && !resolvedAppId) {
        throw new Error(`Could not resolve loan application id for "${applicationId}"`);
      }

      // Check if table exists only if we haven't already verified it in this process
      // But for core tables, we can trust them if the system is up.
      // We'll keep the check but make it non-blocking for known core tables if it fails intermittently.
      const tableCheck = await this.tableExists(TABLES.BRE_EVALUATIONS);
      if (!tableCheck) {
        console.warn(`[BRE] Save Warning: Table ${TABLES.BRE_EVALUATIONS} not detected via information_schema. Attempting insert anyway.`);
      }

      const result = await db.insert(TABLES.BRE_EVALUATIONS, {
        loan_application_id: resolvedAppId, user_id: userId, overall_decision, total_rules_evaluated, rules_passed, rules_failed, rules_warning, approval_score, risk_score, evaluation_results: JSON.stringify(evaluation_results), failed_rules: JSON.stringify(failed_rules), requires_manual_review: requires_manual_review ? 1 : 0, manual_review_reason, evaluated_at: moment().format('YYYY-MM-DD HH:mm:ss')
      }, true);
      return result.insertId;
    } catch (e) {
      console.error('[BRE] Save Error:', e.message || e);
      // Re-throw so the controller can report a proper error to the UI
      throw new Error(`Failed to save BRE evaluation: ${e.message}`);
    }
  }

  async evaluateAndSave(userId, applicationId = null, ruleType = null) {
    const resolvedAppId = await this.resolveLoanApplicationId(applicationId);

    // Invalidate before evaluate so re-runs never read stale CIBIL/bank/profile cache
    if (userId || resolvedAppId) {
      let cacheUserId = userId;
      if (!cacheUserId && resolvedAppId) {
        cacheUserId = (await db.select(TABLES.LOAN_APPLICATIONS, 'user_id', 'id = ?', [resolvedAppId]))?.user_id;
      }
      if (cacheUserId) {
        await this.invalidateApplicationDataCache(cacheUserId, resolvedAppId);
      }
    }

    const evaluation = await this.evaluateApplication(userId, resolvedAppId, ruleType);

    if (resolvedAppId) {
      // Use the userId from evaluation results if it was resolved during data prep
      const effectiveUserId = userId || evaluation.user_id || (await db.select(TABLES.LOAN_APPLICATIONS, 'user_id', 'id = ?', [resolvedAppId]))?.user_id;

      const evaluationId = await this.saveEvaluation(effectiveUserId, resolvedAppId, evaluation);
      evaluation.evaluation_id = evaluationId;
      await this.invalidateApplicationDataCache(effectiveUserId, resolvedAppId);
    }
    return this.attachExplanation(evaluation);
  }

  async evaluatePayload(inputPayload = {}, ruleType = null, policyId = null) {
    const policy = await this.getPolicyDefinition(policyId, ruleType);
    const rules = await this.getActiveRules(ruleType, policyId);
    if (rules.length === 0) return this.attachExplanation({ overall_decision: DECISION.AUTO_APPROVED, requires_manual_review: false, manual_review_reason: '', total_rules_evaluated: 0, rules_passed: 0, rules_failed: 0, rules_warning: 0, rules_skipped: 0, approval_score: 100, risk_score: 0, evaluation_results: [], failed_rules: [], bre_skipped: true, policy_id: policyId || null });
    const results = rules.map(rule => ({ ...this.evaluateRule(rule, inputPayload), rule_id: rule.id }));
    const treeTrace = policy?.rule_tree ? this.evaluatePolicyTree(policy.rule_tree, new Map(results.map(result => [Number(result.rule_id), result]))) : null;
    const treePassed = treeTrace ? treeTrace.passed : false;
    const summary = this.buildDecisionFromResults(results, treePassed, Boolean(policy?.rule_tree), treeTrace);
    return this.attachExplanation({ ...summary, policy_id: policy?.id || policyId || null });
  }

  async simulateEvaluation(inputPayload = {}, ruleType = null, policyId = null, createdBy = null) {
    const evaluation = await this.evaluatePayload(inputPayload, ruleType, policyId);
    if (await this.tableExists(TABLES.BRE_SIMULATIONS)) {
      const result = await db.insert(TABLES.BRE_SIMULATIONS, { policy_id: policyId || null, rule_type: ruleType || null, input_payload: JSON.stringify(inputPayload), overall_decision: evaluation.overall_decision, approval_score: evaluation.approval_score, risk_score: evaluation.risk_score, evaluation_results: JSON.stringify(evaluation.evaluation_results), created_by: createdBy || null });
      evaluation.simulation_id = result.insertId;
    }
    return evaluation;
  }

  formatEvaluationRow(row) {
    if (!row) return null;
    const evaluation = { ...row };
    if (typeof evaluation.evaluation_results === 'string') {
      try {
        evaluation.evaluation_results = JSON.parse(evaluation.evaluation_results);
      } catch {
        evaluation.evaluation_results = [];
      }
    }
    if (typeof evaluation.failed_rules === 'string' && evaluation.failed_rules !== 'null') {
      try {
        evaluation.failed_rules = JSON.parse(evaluation.failed_rules);
      } catch {
        evaluation.failed_rules = [];
      }
    }
    return this.attachExplanation(evaluation);
  }

  async getEvaluationById(evaluationId) {
    const row = await db.select(TABLES.BRE_EVALUATIONS, '*', 'id = ?', [evaluationId]);
    if (!row) {
      throw new Error('Evaluation not found.');
    }
    return this.formatEvaluationRow(row);
  }

  async getLatestEvaluationForApplication(applicationId) {
    const row = await db.select(
      TABLES.BRE_EVALUATIONS,
      '*',
      'loan_application_id = ? ORDER BY evaluated_at DESC LIMIT 1',
      [applicationId]
    );
    return row ? this.formatEvaluationRow(row) : null;
  }

  acquireBreRunLock(applicationId) {
    BRE_RUN_LOCKS.set(String(applicationId), { until: Date.now() + 90000 });
  }

  releaseBreRunLock(applicationId) {
    BRE_RUN_LOCKS.delete(String(applicationId));
  }

  async checkAdminReEvaluateCooldown(applicationId, { force = false } = {}) {
    if (!applicationId) {
      return { allowed: true };
    }

    const lockKey = String(applicationId);
    const lock = BRE_RUN_LOCKS.get(lockKey);
    if (lock && lock.until > Date.now()) {
      return {
        allowed: false,
        code: 'BRE_IN_PROGRESS',
        message: 'BRE is already running for this application. Please wait.',
        retryAfterSec: Math.max(1, Math.ceil((lock.until - Date.now()) / 1000))
      };
    }

    if (force) {
      return { allowed: true };
    }

    const recent = await db.select(
      TABLES.BRE_EVALUATIONS,
      'id, evaluated_at',
      'loan_application_id = ? ORDER BY evaluated_at DESC LIMIT 1',
      [applicationId]
    );

    if (!recent?.evaluated_at) {
      return { allowed: true };
    }

    const elapsedSec = (Date.now() - moment(recent.evaluated_at).valueOf()) / 1000;
    if (elapsedSec < ADMIN_BRE_COOLDOWN_SEC) {
      return {
        allowed: false,
        code: 'BRE_COOLDOWN',
        message: `BRE ran ${Math.floor(elapsedSec)}s ago. Wait ${Math.ceil(ADMIN_BRE_COOLDOWN_SEC - elapsedSec)}s, or hold Shift and click RE-RUN to force.`,
        retryAfterSec: Math.max(1, Math.ceil(ADMIN_BRE_COOLDOWN_SEC - elapsedSec)),
        evaluationId: recent.id
      };
    }

    return { allowed: true };
  }

  async adminReEvaluate(userId, applicationId, ruleType = null, options = {}) {
    const resolvedAppId = await this.resolveLoanApplicationId(applicationId);
    const gate = await this.checkAdminReEvaluateCooldown(resolvedAppId || applicationId, options);
    if (!gate.allowed) {
      const err = new Error(gate.message);
      err.code = gate.code;
      err.retryAfterSec = gate.retryAfterSec;
      err.status = gate.code === 'BRE_COOLDOWN' ? 429 : 409;
      if (gate.evaluationId) {
        err.existing = await this.getEvaluationById(gate.evaluationId);
      }
      throw err;
    }

    if (resolvedAppId) {
      this.acquireBreRunLock(resolvedAppId);
    }

    try {
      return await this.evaluateAndSave(userId, resolvedAppId, ruleType);
    } finally {
      if (resolvedAppId) {
        this.releaseBreRunLock(resolvedAppId);
      }
    }
  }

  async getEvaluationHistory(userId = null, applicationId = null, limit = 10) {
    let where = '1=1';
    const params = [];
    if (userId) { where += ' AND user_id = ?'; params.push(userId); }
    if (applicationId) { where += ' AND loan_application_id = ?'; params.push(applicationId); }
    const rows = await db.selectAll(TABLES.BRE_EVALUATIONS, '*', where, params, `ORDER BY evaluated_at DESC LIMIT ${limit}`);
    return rows.map((row) => this.formatEvaluationRow(row));
  }

  async getPendingManualReviews(page = 1, limit = 20) {
    const offset = (page - 1) * limit;
    const where = 'requires_manual_review = 1 AND manual_decision = ?';
    const params = ['pending'];

    const total = await db.count(TABLES.BRE_EVALUATIONS, where, params);

    // Join with user profile and application for context
    const query = `
      SELECT 
        e.*,
        e.loan_application_id,
        p.full_name AS user_name,
        p.full_name,
        p.pancard,
        a.lead_id,
        a.loan_account_number,
        COALESCE(a.loan_account_number, a.lead_id) AS application_loan_id,
        a.principal_amount,
        a.tenure_days
      FROM ${TABLES.BRE_EVALUATIONS} e
      JOIN ${TABLES.USER_PROFILES} p ON e.user_id = p.user_id
      JOIN ${TABLES.LOAN_APPLICATIONS} a ON e.loan_application_id = a.id
      WHERE e.requires_manual_review = 1 AND e.manual_decision = 'pending'
      ORDER BY e.evaluated_at DESC
      LIMIT ? OFFSET ?
    `;

    const reviews = await db.queryAll(query, [limit, offset]);

    return {
      reviews: (reviews || []).map((r) => ({
        ...r,
        application_number: r.loan_account_number || r.lead_id || null,
      })),
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit)
      }
    };
  }

  async updateManualDecision(evaluationId, decision, notes, adminId) {
    if (evaluationId == null || evaluationId === '') {
      throw new Error('Evaluation id is required.');
    }
    if (!['approved', 'rejected'].includes(decision)) {
      throw new Error('Invalid manual decision. Must be approved or rejected.');
    }

    const evaluation = await db.select(TABLES.BRE_EVALUATIONS, '*', 'id = ?', [evaluationId]);
    if (!evaluation) {
      throw new Error('Evaluation not found.');
    }

    const updatedData = {
      manual_decision: decision,
      manual_notes: notes == null ? null : notes,
      manual_reviewed_by: adminId ?? null,
      manual_reviewed_at: moment().format('YYYY-MM-DD HH:mm:ss')
    };

    await db.update(TABLES.BRE_EVALUATIONS, updatedData, 'id = ?', [evaluationId]);

    // If decision is approval/rejection, we should also update the loan application status
    // only if it's currently under_review
    const application = await db.select(
      TABLES.LOAN_APPLICATIONS,
      '*',
      'id = ?',
      [evaluation.loan_application_id]
    );

    if (application && application.application_status === 'under_review') {
      const newStatus = decision === 'approved' ? 'approved' : 'rejected';
      await db.update(
        TABLES.LOAN_APPLICATIONS,
        { application_status: newStatus },
        'id = ?',
        [evaluation.loan_application_id]
      );

      // Log status history
      await db.insert(TABLES.STATUS_HISTORY, {
        application_id: evaluation.loan_application_id,
        status: newStatus,
        changed_by: adminId ?? null,
        remarks: `Manual BRE Decision: ${decision}. Notes: ${notes || ''}`
      });
    }

    return {
      success: true,
      message: `Manual decision recorded as ${decision}`,
      evaluation_id: evaluationId
    };
  }
}

const breService = new BREService();

// Attach constants for external use
breService.DECISION = DECISION;
breService.MANUAL_DECISION = MANUAL_DECISION;
breService.RULE_TYPE = RULE_TYPE;
breService.FAILURE_ACTION = FAILURE_ACTION;
breService.ADMIN_BRE_COOLDOWN_SEC = ADMIN_BRE_COOLDOWN_SEC;

module.exports = breService;
