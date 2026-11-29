const db = require('../../../../config/database');
const redis = require('../../../../utils/infra/redis');

const TABLES = require('../../../../config/tables');

const DEFAULT_OPERATORS_BY_TYPE = {
    number: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'],
    boolean: ['=', '!='],
    array: ['IN', 'NOT_IN'],
    date: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'],
    json: ['=', '!='],
    string: ['=', '!=', 'IN', 'NOT_IN', 'CONTAINS', 'NOT_CONTAINS', 'REGEX'],
};

class BREAdminService {
    async tableExists(tableName) {
        const result = await db.query(
            `SELECT COUNT(*) as count
             FROM information_schema.tables
             WHERE table_schema = DATABASE() AND table_name = ?`,
            [tableName]
        );

        return Number(result?.count || 0) > 0;
    }

    inferFieldLabel(fieldName = '') {
        return fieldName
            .split('_')
            .filter(Boolean)
            .map(part => part.charAt(0).toUpperCase() + part.slice(1))
            .join(' ');
    }

    inferFieldCategory(fieldName = '') {
        if (fieldName.includes('age') || fieldName.includes('gender')) return 'Applicant Details';
        if (fieldName.includes('salary') || fieldName.includes('income')) return 'Income';
        if (fieldName.includes('employment') || fieldName.includes('job') || fieldName.includes('company')) return 'Employment';
        if (fieldName.includes('cibil') || fieldName.includes('credit')) return 'Credit';
        if (fieldName.includes('city') || fieldName.includes('state') || fieldName.includes('pincode')) return 'Location';
        if (fieldName.includes('email') || fieldName.includes('mobile') || fieldName.includes('otp') || fieldName.includes('verified')) return 'Verification';
        if (fieldName.includes('loan') || fieldName.includes('default') || fieldName.includes('risk')) return 'Risk';
        return 'General';
    }

    inferFieldType(fieldName = '', valueType = 'string', expectedValue = null) {
        const normalizedType = String(valueType || 'string').toLowerCase();
        if (['number', 'boolean', 'array', 'date', 'json', 'string'].includes(normalizedType)) {
            return normalizedType;
        }

        if (fieldName.startsWith('is_') || fieldName.startsWith('has_') || fieldName.endsWith('_verified')) {
            return 'boolean';
        }

        if (typeof expectedValue === 'string' && ['true', 'false'].includes(expectedValue.toLowerCase())) {
            return 'boolean';
        }

        return 'string';
    }

    normalizeRulePayload(ruleData = {}) {
        const failureAction = (ruleData.failure_action || 'manual_review').toString().toLowerCase();
        const normalizeFlag = (value) => {
            if (value === undefined) return value;
            if (typeof value === 'string') {
                return ['1', 'true', 'yes'].includes(value.toLowerCase()) ? 1 : 0;
            }
            return value ? 1 : 0;
        };
        const parsedCategoryId = ruleData.category_id !== undefined && ruleData.category_id !== null
            ? parseInt(ruleData.category_id, 10)
            : ruleData.category_id;

        return {
            ...ruleData,
            category_id: Number.isNaN(parsedCategoryId) ? null : parsedCategoryId,
            rule_type: ruleData.rule_type ? ruleData.rule_type.toString().toLowerCase() : 'eligibility',
            value_type: ruleData.value_type ? ruleData.value_type.toString().toLowerCase() : 'string',
            failure_action: failureAction,
            rule_description: ruleData.rule_description || ruleData.description || null,
            is_active: normalizeFlag(ruleData.is_active),
            is_mandatory: normalizeFlag(ruleData.is_mandatory),
        };
    }

    async getAllRules(policyId = null) {
        const hasPolicyTables = await this.tableExists(TABLES.BRE_POLICIES) && await this.tableExists(TABLES.BRE_POLICY_RULES);

        if (policyId && hasPolicyTables) {
            const query = `
                SELECT
                    r.id, r.rule_code, r.rule_name, r.category_id, r.rule_type, r.field_name, 
                    r.operator, r.value_type, r.expected_value, r.priority, r.is_active, 
                    r.is_mandatory, r.failure_action, r.failure_message,
                    c.category_name,
                    pr.policy_id,
                    COALESCE(pr.priority_override, r.priority) as effective_priority,
                    pr.is_active as policy_rule_active
                FROM ${TABLES.BRE_POLICY_RULES} pr
                JOIN ${TABLES.BRE_RULES} r ON pr.rule_id = r.id
                LEFT JOIN ${TABLES.BRE_CATEGORIES} c ON r.category_id = c.id
                WHERE pr.policy_id = ?
                ORDER BY COALESCE(pr.priority_override, r.priority) ASC, r.id ASC
            `;

            return db.queryAll(query, [policyId]);
        }

        const query = `
            SELECT
                r.id, r.rule_code, r.rule_name, r.category_id, r.rule_type, r.field_name, 
                r.operator, r.value_type, r.expected_value, r.priority, r.is_active, 
                r.is_mandatory, r.failure_action, r.failure_message,
                c.category_name
            FROM ${TABLES.BRE_RULES} r
            LEFT JOIN ${TABLES.BRE_CATEGORIES} c ON r.category_id = c.id
            ORDER BY r.priority ASC, r.id ASC
        `;

        return db.queryAll(query);
    }

    async getRuleById(id) {
        const rule = await db.select(TABLES.BRE_RULES, 'id, rule_code, rule_name, category_id, rule_description, rule_type, field_name, operator, value_type, expected_value, priority, is_active, is_mandatory, failure_action, failure_message, conditional_field, conditional_operator, conditional_value', 'id = ?', [id]);
        if (!rule) {
            throw new Error('Rule not found');
        }
        return rule;
    }

    async createRule(ruleData) {
        const normalized = this.normalizeRulePayload(ruleData);
        const {
            rule_code,
            rule_name,
            category_id,
            rule_description,
            rule_type,
            field_name,
            operator,
            value_type,
            expected_value,
            priority,
            is_active,
            is_mandatory,
            failure_action,
            failure_message,
            conditional_field,
            conditional_operator,
            conditional_value
        } = normalized;

        if (!rule_code || !rule_name || !category_id || !field_name || !operator) {
            throw new Error('Missing required fields for creating a rule.');
        }

        const result = await db.insert(TABLES.BRE_RULES, {
            rule_code,
            rule_name,
            category_id,
            rule_description,
            rule_type: rule_type || 'eligibility',
            field_name,
            operator,
            value_type: value_type || 'string',
            expected_value: expected_value || null,
            priority: priority || 100,
            is_active: is_active !== undefined ? is_active : true,
            is_mandatory: is_mandatory !== undefined ? is_mandatory : true,
            failure_action: failure_action || 'manual_review',
            failure_message: failure_message || 'Rule failed, requires manual review.',
            conditional_field: conditional_field || null,
            conditional_operator: conditional_operator || null,
            conditional_value: conditional_value || null,
        });

        // Invalidate BRE cache
        await this.clearBRECache();

        return this.getRuleById(result.insertId);
    }

    async clearBRECache() {
        try {
            const keys = await redis.keys('bre:*');
            if (keys && keys.length > 0) {
                await redis.del(...keys);
                console.log(`[BRE Admin] Cache cleared: ${keys.length} keys removed`);
            }
            return true;
        } catch (e) {
            console.error('[BRE Admin] Failed to clear cache:', e.message);
            return false;
        }
    }

    async updateRule(id, ruleData, changedBy = 0) {
        const existingRule = await this.getRuleById(id);
        const normalized = this.normalizeRulePayload(ruleData);

        const updateFields = {};
        const allowedFields = [
            'rule_code', 'rule_name', 'category_id', 'rule_description',
            'rule_type', 'field_name', 'operator', 'value_type',
            'expected_value', 'priority', 'is_active', 'is_mandatory',
            'failure_action', 'failure_message', 'conditional_field',
            'conditional_operator', 'conditional_value'
        ];

        allowedFields.forEach(field => {
            if (normalized[field] !== undefined) {
                updateFields[field] = normalized[field];
            }
        });

        if (Object.keys(updateFields).length === 0) {
            throw new Error('No valid fields provided for update');
        }

        const nextRuleState = { ...existingRule, ...updateFields };
        const action = Object.prototype.hasOwnProperty.call(updateFields, 'is_active')
            ? (updateFields.is_active ? 'activated' : 'deactivated')
            : 'updated';

        await db.insert(TABLES.BRE_RULE_HISTORY, {
            rule_id: id,
            action,
            old_value: JSON.stringify(existingRule),
            new_value: JSON.stringify(nextRuleState),
            changed_by: Number(changedBy) || 0,
            change_reason: normalized.change_reason || null,
        });

        const versionTableExists = await this.tableExists(TABLES.BRE_RULE_VERSIONS);
        if (versionTableExists) {
            const currentVersion = await db.query(
                `SELECT COALESCE(MAX(version_no), 0) as max_version
                 FROM ${TABLES.BRE_RULE_VERSIONS}
                 WHERE rule_id = ?`,
                [id]
            );

            await db.insert(TABLES.BRE_RULE_VERSIONS, {
                rule_id: id,
                version_no: Number(currentVersion?.max_version || 0) + 1,
                snapshot: JSON.stringify(nextRuleState),
                change_summary: normalized.change_reason || 'Rule updated',
                created_by: Number(changedBy) || null,
            });
        }

        const result = await db.update(TABLES.BRE_RULES, updateFields, 'id = ?', [id]);

        if (result.affectedRows === 0) {
            throw new Error('Rule not found or no changes made.');
        }

        // Invalidate BRE cache
        await this.clearBRECache();

        return this.getRuleById(id);
    }

    async deleteRule(id) {
        const result = await db.delete(TABLES.BRE_RULES, 'id = ?', [id]);

        if (result.affectedRows === 0) {
            throw new Error('Rule not found.');
        }

        // Invalidate BRE cache
        await this.clearBRECache();

        return {
            success: true,
            message: 'Rule deleted successfully'
        };
    }

    async getAllCategories() {
        return db.selectAll(TABLES.BRE_CATEGORIES, 'id, category_name, category_description', '', [], 'ORDER BY category_name ASC');
    }

    deriveFieldsFromRules(rules = []) {
        const fieldMap = new Map();

        rules.forEach(rule => {
            if (!rule.field_name) return;

            const fieldType = this.inferFieldType(rule.field_name, rule.value_type, rule.expected_value);
            const existing = fieldMap.get(rule.field_name);
            const operators = new Set(existing?.allowed_operators || DEFAULT_OPERATORS_BY_TYPE[fieldType] || DEFAULT_OPERATORS_BY_TYPE.string);
            operators.add(rule.operator);

            let allowedValues = existing?.allowed_values || null;
            if (['IN', 'NOT_IN'].includes(rule.operator) && typeof rule.expected_value === 'string') {
                try {
                    const parsed = JSON.parse(rule.expected_value);
                    if (Array.isArray(parsed)) {
                        allowedValues = parsed.map(value => String(value));
                    }
                } catch (error) {
                    allowedValues = allowedValues;
                }
            }

            fieldMap.set(rule.field_name, {
                field_key: rule.field_name,
                field_label: existing?.field_label || this.inferFieldLabel(rule.field_name),
                field_type: fieldType,
                field_category: existing?.field_category || this.inferFieldCategory(rule.field_name),
                allowed_operators: Array.from(operators),
                allowed_values: allowedValues,
                help_text: existing?.help_text || 'Derived from existing BRE rules.',
                source_table: null,
                source_column: null,
                is_active: 1,
            });
        });

        return Array.from(fieldMap.values()).sort((a, b) =>
            a.field_category.localeCompare(b.field_category) || a.field_label.localeCompare(b.field_label)
        );
    }

    async getFieldMaster() {
        const FIELD_DEFINITIONS = [
            // Category 1: Basic
            { field_key: 'applicant_age', field_label: 'Applicant Age', field_type: 'number', field_category: 'Basic', allowed_operators: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'] },
            { field_key: 'blacklisted_pincode', field_label: 'Blacklisted Pincode', field_type: 'string', field_category: 'Location', allowed_operators: ['=', '!='] },
            { field_key: 'current_pincode_sourcing', field_label: 'Current Pincode Sourcing', field_type: 'string', field_category: 'Location', allowed_operators: ['=', '!='] },
            { field_key: 'mobile_verified_status', field_label: 'Mobile Verified Status', field_type: 'string', field_category: 'Basic', allowed_operators: ['=', '!='] },
            { field_key: 'applicants_employment', field_label: 'Employment Type', field_type: 'string', field_category: 'Employment', allowed_operators: ['=', '!=', 'IN', 'NOT_IN'] },
            { field_key: 'current_city_sourcing', field_label: 'Current City Sourcing', field_type: 'string', field_category: 'Location', allowed_operators: ['=', '!='] },
            { field_key: 'office_email_verified', field_label: 'Office Email Verified', field_type: 'string', field_category: 'Basic', allowed_operators: ['=', '!='] },
            { field_key: 'personal_email_verified', field_label: 'Personal Email Verified', field_type: 'string', field_category: 'Basic', allowed_operators: ['=', '!='] },
            { field_key: 'customer_monthly_income', field_label: 'Monthly Income', field_type: 'number', field_category: 'Financial', allowed_operators: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'] },
            
            // Category 2: Document
            { field_key: 'customer_digital_ekyc', field_label: 'Aadhaar EKYC', field_type: 'string', field_category: 'Document', allowed_operators: ['=', '!='] },
            { field_key: 'aadhaar_ocr_status', field_label: 'Aadhaar OCR', field_type: 'string', field_category: 'Document', allowed_operators: ['=', '!='] },
            { field_key: 'bank_account_aggregator_data', field_label: 'Account Aggregator Data', field_type: 'string', field_category: 'Banking', allowed_operators: ['=', '!='] },
            { field_key: 'pancard_verify', field_label: 'PAN NSDL Verify', field_type: 'string', field_category: 'Document', allowed_operators: ['=', '!='] },
            { field_key: 'bank_statement_uploaded', field_label: 'Bank Statement Uploaded', field_type: 'string', field_category: 'Banking', allowed_operators: ['=', '!='] },
            { field_key: 'pan_ocr_status', field_label: 'PAN OCR Status', field_type: 'string', field_category: 'Document', allowed_operators: ['=', '!='] },
            
            // Category 3: Re-loan
            { field_key: 'eligible_for_reloan_flag', field_label: 'Eligible for Re-loan', field_type: 'string', field_category: 'Re-loan', allowed_operators: ['=', '!='] },
            { field_key: 'recommended_loan_amount', field_label: 'Recommended Amount', field_type: 'number', field_category: 'Loan', allowed_operators: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'] },
            { field_key: 'final_fodr_percentage', field_label: 'Final FODR %', field_type: 'number', field_category: 'Financial', allowed_operators: ['=', '!=', '>', '<', '>=', '<='] },
            { field_key: 'applied_loan_amount', field_label: 'Applied Amount', field_type: 'number', field_category: 'Loan', allowed_operators: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'] },
            { field_key: 'applied_loan_tenure', field_label: 'Applied Tenure', field_type: 'number', field_category: 'Loan', allowed_operators: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'] },

            // Category 4: Stability
            { field_key: 'employment_months', field_label: 'Employment Months', field_type: 'number', field_category: 'Stability', allowed_operators: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'] },
            { field_key: 'customer_residence_since_months', field_label: 'Residence Months', field_type: 'number', field_category: 'Stability', allowed_operators: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'] },
            { field_key: 'bank_analysis_fraud_score', field_label: 'Bank Fraud Score', field_type: 'number', field_category: 'Banking', allowed_operators: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'] },
            { field_key: 'bank_analysis_average_balance', field_label: 'Statment Avg Balance', field_type: 'number', field_category: 'Banking', allowed_operators: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'] },

            // Category 6: CIBIL
            { field_key: 'active_loan', field_label: 'Active Loan detected', field_type: 'string', field_category: 'CIBIL', allowed_operators: ['=', '!='] },
            { field_key: 'black_list_response', field_label: 'Blacklist Status', field_type: 'string', field_category: 'Risk', allowed_operators: ['=', '!='] },
            { field_key: 'bureau_score', field_label: 'CIBIL Score', field_type: 'number', field_category: 'CIBIL', allowed_operators: ['=', '!=', '>', '<', '>=', '<=', 'BETWEEN'] },
            { field_key: 'over_due_accounts', field_label: 'Overdue Accounts', field_type: 'number', field_category: 'CIBIL', allowed_operators: ['=', '!=', '>', '<', '>=', '<='] },
            { field_key: 'dedupe_match_count', field_label: 'Internal Dedupe Matches', field_type: 'number', field_category: 'Risk', allowed_operators: ['=', '!=', '>', '<', '>=', '<='] }
        ];

        return FIELD_DEFINITIONS;
    }

    async getAllPolicies() {
        const hasPolicyTables = await this.tableExists(TABLES.BRE_POLICIES) && await this.tableExists(TABLES.BRE_POLICY_RULES);

        if (!hasPolicyTables) {
            const rules = await this.getAllRules();
            return [{
                id: 'default-runtime',
                policy_code: 'DEFAULT_RUNTIME',
                policy_name: 'Runtime Default Policy',
                policy_description: 'Fallback policy using all active BRE rules.',
                rule_type: 'eligibility',
                status: 'published',
                version_no: 1,
                is_default: 1,
                is_active: 1,
                total_rules: rules.length,
                active_rules: rules.filter(rule => rule.is_active).length,
            }];
        }

        const query = `
            SELECT
                p.id, p.policy_code, p.policy_name, p.status, p.version_no, p.is_default, p.is_active, p.updated_at,
                COUNT(pr.id) as total_rules,
                SUM(CASE WHEN pr.is_active = 1 THEN 1 ELSE 0 END) as active_rules
            FROM ${TABLES.BRE_POLICIES} p
            LEFT JOIN ${TABLES.BRE_POLICY_RULES} pr ON p.id = pr.policy_id
            GROUP BY p.id
            ORDER BY p.is_default DESC, p.updated_at DESC, p.id DESC
        `;

        const policies = await db.queryAll(query);
        return policies.map(policy => ({
            ...policy,
            rule_tree: policy.rule_tree ? JSON.parse(policy.rule_tree) : null,
        }));
    }

    async getPolicyById(id) {
        const hasPolicyTables = await this.tableExists(TABLES.BRE_POLICIES) && await this.tableExists(TABLES.BRE_POLICY_RULES);
        if (!hasPolicyTables) {
            throw new Error('Policy tables are not available. Run the BRE foundation migration first.');
        }

        const policy = await db.select(TABLES.BRE_POLICIES, 'id, policy_code, policy_name, policy_description, rule_type, rule_tree, status, version_no, is_default, is_active', 'id = ?', [id]);
        if (!policy) {
            throw new Error('Policy not found');
        }

        const rules = await this.getAllRules(id);
        return {
            ...policy,
            rule_tree: policy.rule_tree ? JSON.parse(policy.rule_tree) : null,
            rules,
        };
    }

    async createPolicy(policyData, changedBy = null) {
        const hasPolicyTables = await this.tableExists(TABLES.BRE_POLICIES) && await this.tableExists(TABLES.BRE_POLICY_RULES);
        if (!hasPolicyTables) {
            throw new Error('Policy tables are not available. Run the BRE foundation migration first.');
        }

        const {
            policy_code,
            policy_name,
            policy_description,
            rule_type,
            rule_tree = null,
            status = 'draft',
            is_default = 0,
            is_active = 1,
            rule_ids = [],
        } = policyData;

        if (!policy_code || !policy_name) {
            throw new Error('policy_code and policy_name are required');
        }

        if (is_default) {
            await db.update(TABLES.BRE_POLICIES, { is_default: 0 }, '1 = 1', []);
        }

        const result = await db.insert(TABLES.BRE_POLICIES, {
            policy_code,
            policy_name,
            policy_description: policy_description || null,
            rule_type: rule_type || 'eligibility',
            rule_tree: rule_tree ? JSON.stringify(rule_tree) : null,
            status,
            version_no: 1,
            is_default: is_default ? 1 : 0,
            is_active: is_active ? 1 : 0,
            created_by: changedBy,
            updated_by: changedBy,
        });

        const policyId = result.insertId;

        for (const ruleId of rule_ids) {
            await db.insert(TABLES.BRE_POLICY_RULES, {
                policy_id: policyId,
                rule_id: ruleId,
                priority_override: null,
                is_active: 1,
            });
        }

        // Invalidate BRE cache
        await this.clearBRECache();

        return this.getPolicyById(policyId);
    }

    async updatePolicy(id, policyData, changedBy = null) {
        const hasPolicyTables = await this.tableExists(TABLES.BRE_POLICIES) && await this.tableExists(TABLES.BRE_POLICY_RULES);
        if (!hasPolicyTables) {
            throw new Error('Policy tables are not available. Run the BRE foundation migration first.');
        }

        const existing = await db.select(TABLES.BRE_POLICIES, 'id, policy_code, policy_name, policy_description, rule_tree, is_active, is_default, status', 'id = ?', [id]);
        if (!existing) {
            throw new Error('Policy not found');
        }

        const updateFields = {};
        ['policy_code', 'policy_name', 'policy_description', 'rule_type', 'status', 'is_active'].forEach(field => {
            if (policyData[field] !== undefined) {
                updateFields[field] = field === 'is_active' ? (policyData[field] ? 1 : 0) : policyData[field];
            }
        });

        if (policyData.rule_tree !== undefined) {
            updateFields.rule_tree = policyData.rule_tree ? JSON.stringify(policyData.rule_tree) : null;
        }

        if (policyData.is_default !== undefined) {
            if (policyData.is_default) {
                await db.update(TABLES.BRE_POLICIES, { is_default: 0 }, '1 = 1', []);
            }
            updateFields.is_default = policyData.is_default ? 1 : 0;
        }

        updateFields.updated_by = changedBy;

        if (Object.keys(updateFields).length > 0) {
            await db.update(TABLES.BRE_POLICIES, updateFields, 'id = ?', [id]);
        }

        if (Array.isArray(policyData.rule_ids)) {
            await db.delete(TABLES.BRE_POLICY_RULES, 'policy_id = ?', [id]);
            for (const ruleId of policyData.rule_ids) {
                await db.insert(TABLES.BRE_POLICY_RULES, {
                    policy_id: id,
                    rule_id: ruleId,
                    priority_override: null,
                    is_active: 1,
                });
            }
        }

        // Invalidate BRE cache
        await this.clearBRECache();

        return this.getPolicyById(id);
    }

    async getRuleHistory(ruleId = null, limit = 100) {
        const where = [];
        const params = [];

        if (ruleId) {
            where.push('h.rule_id = ?');
            params.push(ruleId);
        }

        const query = `
            SELECT
                h.id, h.rule_id, h.action, h.changed_by, h.changed_at, h.change_reason,
                r.rule_name,
                r.rule_code,
                a.full_name as performed_by_name
            FROM ${TABLES.BRE_RULE_HISTORY} h
            LEFT JOIN ${TABLES.BRE_RULES} r ON h.rule_id = r.id
            LEFT JOIN ${TABLES.ADMINS} a ON h.changed_by = a.id
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY h.changed_at DESC, h.id DESC
            LIMIT ${Math.max(1, Number(limit) || 100)}
        `;

        const history = await db.queryAll(query, params);
        return history;
    }

    async activateAllRules() {
        const result = await db.update(TABLES.BRE_RULES, { is_active: 1 }, '1 = 1', []);
        return {
            success: true,
            message: `${result.affectedRows} rules activated successfully`,
            affectedRows: result.affectedRows
        };
    }

    async toggleRuleStatus(id, isActive) {
        const result = await db.update(TABLES.BRE_RULES, { is_active: isActive ? 1 : 0 }, 'id = ?', [id]);
        if (result.affectedRows === 0) {
            throw new Error('Rule not found');
        }
        return { id: Number(id), is_active: isActive ? 1 : 0 };
    }
}

module.exports = new BREAdminService();
