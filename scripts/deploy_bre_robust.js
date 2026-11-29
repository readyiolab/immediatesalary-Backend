const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const CATEGORIES = [
    { id: 1, name: 'Basic Criteria', description: 'Rule definitions for basic eligibility like age, location, and identity.' },
    { id: 2, name: 'Document Criteria', description: 'Verification of Aadhaar, PAN, and Bank Account details.' },
    { id: 3, name: 'Re-loan Eligibility Criteria', description: 'Criteria for existing customers and repeat loans.' },
    { id: 4, name: 'Banking Stability Criteria', description: 'Average balance, stability, and fraud detection.' },
    { id: 5, name: 'Company Criteria', description: 'Employer-specific checks for salaried employees.' },
    { id: 6, name: 'CIBIL/Misc Criteria', description: 'Credit score, overdue accounts, and deduplication.' }
];

const RULES = [
    // Category 1: Basic Criteria (9 Rules)
    {
        category_id: 1, rule_code: 'AGE_CRITERIA', rule_name: 'Age Criteria',
        field_name: 'applicant_age', operator: 'BETWEEN', value_type: 'number', expected_value: '{"min": 24, "max": 58}',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Applicant age must be between 24 and 58 years (or 21-56 for high income).'
    },
    {
        category_id: 1, rule_code: 'BLACKLISTED_PINCODE', rule_name: 'Blacklisted Pincode Criteria',
        field_name: 'blacklisted_pincode', operator: '=', value_type: 'string', expected_value: 'No',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Pincode is blacklisted.'
    },
    {
        category_id: 1, rule_code: 'CURRENT_CITY_SOURCE', rule_name: 'Current City Pincode Criteria',
        field_name: 'current_pincode_sourcing', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Pincode sourcing not enabled.'
    },
    {
        category_id: 1, rule_code: 'MOBILE_OTP_VERIFY', rule_name: 'Customer Mobile OTP',
        field_name: 'mobile_verified_status', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Mobile OTP verification pending.'
    },
    {
        category_id: 1, rule_code: 'EMPLOYMENT_TYPE', rule_name: 'Employment Type',
        field_name: 'applicants_employment', operator: 'IN', value_type: 'array', expected_value: '["Salaried"]',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Only salaried employees are eligible.'
    },
    {
        category_id: 1, rule_code: 'LOCATION_CITY_SOURCE', rule_name: 'Location Criteria',
        field_name: 'current_city_sourcing', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'City sourcing not enabled.'
    },
    {
        category_id: 1, rule_code: 'OFFICE_EMAIL_VERIFY', rule_name: 'Office Email Verification',
        field_name: 'office_email_verified', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Office email remains unverified.'
    },
    {
        category_id: 1, rule_code: 'PERSONAL_EMAIL_VERIFY', rule_name: 'Personal Email Verification',
        field_name: 'personal_email_verified', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Personal email must be verified.'
    },
    {
        category_id: 1, rule_code: 'SALARY_CITY_CATEGORY', rule_name: 'Salary Criteria with City Category',
        field_name: 'customer_monthly_income', operator: '>=', value_type: 'number', expected_value: '20000',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Salary check based on city category.'
    },

    // Category 2: Document Criteria (10 Rules)
    {
        category_id: 2, rule_code: 'AADHAAR_EKYC', rule_name: 'Aadhaar EKYC Verification',
        field_name: 'customer_digital_ekyc', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Aadhaar EKYC verification failed.'
    },
    {
        category_id: 2, rule_code: 'AADHAAR_OCR', rule_name: 'Aadhaar OCR Verification',
        field_name: 'aadhaar_ocr_status', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Aadhaar OCR optional verification.'
    },
    {
        category_id: 2, rule_code: 'BANK_AGGREGATOR', rule_name: 'Bank Account Aggregator',
        field_name: 'bank_account_aggregator_data', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Aggregator data not used.'
    },
    {
        category_id: 2, rule_code: 'BANK_AGGREGATOR_MATCH', rule_name: 'Bank Account Aggregator & Bank Account Match',
        field_name: 'bank_account_aggregator_account_no', operator: '=', value_type: 'string', expected_value: 'matched',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Aggregator account mismatch.'
    },
    {
        category_id: 2, rule_code: 'BANK_ACCOUNT_VERIFY', rule_name: 'Bank Account Verification',
        field_name: 'pancard_verify', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Bank account verification or name match failed.'
    },
    {
        category_id: 2, rule_code: 'BANK_STMT_ACCOUNT_MATCH', rule_name: 'Bank Statement & Bank Account Match',
        field_name: 'bank_statement_uploaded', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Bank statement mismatch with account number.'
    },
    {
        category_id: 2, rule_code: 'BANKING_DOC', rule_name: 'Banking Document',
        field_name: 'bank_statement_uploaded', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Banking document informational.'
    },
    {
        category_id: 2, rule_code: 'DOB_VERIFY', rule_name: 'DOB Verification',
        field_name: 'pancard_verify', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'DOB mismatch in provided documents.'
    },
    {
        category_id: 2, rule_code: 'PAN_NSDL', rule_name: 'PAN NSDL Verification',
        field_name: 'pancard_verify', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'PAN verification with NSDL failed.'
    },
    {
        category_id: 2, rule_code: 'PAN_OCR', rule_name: 'PAN OCR Verification',
        field_name: 'pan_ocr_status', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'PAN OCR optional verification.'
    },

    // Category 3: Re-loan Eligibility Criteria (7 Rules)
    {
        category_id: 3, rule_code: 'RELOAN_ELIGIBLE', rule_name: 'Eligible For Re-Loan',
        field_name: 'eligible_for_reloan_flag', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Only for repeat customers.'
    },
    {
        category_id: 3, rule_code: 'LOAN_AMT_ELIGIBLE', rule_name: 'Eligible Loan Amount',
        field_name: 'recommended_loan_amount', operator: '<=', value_type: 'number', expected_value: '9000',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Amount exceeds recommended limit.'
    },
    {
        category_id: 3, rule_code: 'LOAN_TENURE_ELIGIBLE', rule_name: 'Eligible Loan Tenure',
        field_name: 'recommended_loan_tenure', operator: '<=', value_type: 'number', expected_value: '24',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Tenure exceeds recommended limit.'
    },
    {
        category_id: 3, rule_code: 'FODR_LIMIT', rule_name: 'Final FODR Percentage',
        field_name: 'final_fodr_percentage', operator: '<=', value_type: 'number', expected_value: '65',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'FODR percentage exceeds the limit of 65%.'
    },
    {
        category_id: 3, rule_code: 'LAST_LOAN_DPD', rule_name: 'Last Loan DPD',
        field_name: 'last_loan_dpd', operator: '<=', value_type: 'number', expected_value: '15',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Repeat customer history check.'
    },
    {
        category_id: 3, rule_code: 'LOAN_AMT_LIMITS', rule_name: 'Min and Max Loan Amount',
        field_name: 'applied_loan_amount', operator: 'BETWEEN', value_type: 'number', expected_value: '{"min": 5000, "max": 120000}',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Loan amount must be between 5,000 and 1,20,000.'
    },
    {
        category_id: 3, rule_code: 'LOAN_TENURE_LIMITS', rule_name: 'Min and Max Loan Tenure',
        field_name: 'applied_loan_tenure', operator: 'BETWEEN', value_type: 'number', expected_value: '{"min": 7, "max": 30}',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Loan tenure must be between 7 and 30 days.'
    },

    // Category 4: Banking Stability Criteria (6 Rules)
    {
        category_id: 4, rule_code: 'EMPLOYMENT_VINTAGE', rule_name: 'Current Employment Experience',
        field_name: 'employment_months', operator: '>=', value_type: 'number', expected_value: '12',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational check: Job vintage.'
    },
    {
        category_id: 4, rule_code: 'RESIDENCE_VINTAGE', rule_name: 'Current Residence Since',
        field_name: 'customer_residence_since_months', operator: '>=', value_type: 'number', expected_value: '12',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational check: Address stability.'
    },
    {
        category_id: 4, rule_code: 'BANK_AA_BAL', rule_name: 'Bank Account Aggregator Average Monthly Balance',
        field_name: 'bank_account_aggregator_average_balance', operator: '>=', value_type: 'number', expected_value: '10000',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Aggregation balance low.'
    },
    {
        category_id: 4, rule_code: 'BANK_AA_SCORE', rule_name: 'Bank Account Aggregator Score',
        field_name: 'bank_account_aggregator_score', operator: '>', value_type: 'number', expected_value: '700',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Aggregation score check.'
    },
    {
        category_id: 4, rule_code: 'BANK_STMT_AVG_BAL', rule_name: 'Bank Statement Average Monthly Balance',
        field_name: 'bank_analysis_average_balance', operator: '>=', value_type: 'number', expected_value: '10000',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Average monthly balance check.'
    },
    {
        category_id: 4, rule_code: 'BANK_FRAUD_CHECK', rule_name: 'Bank Statement Fraud Score',
        field_name: 'bank_analysis_fraud_score', operator: '<=', value_type: 'number', expected_value: '0',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Suspicious bank statement detected.'
    },

    // Category 5: Company Criteria (7 Rules)
    {
        category_id: 5, rule_code: 'COMPANY_AGE', rule_name: 'Company Age',
        field_name: 'company_age', operator: '>=', value_type: 'number', expected_value: '1',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational: Company stability.'
    },
    {
        category_id: 5, rule_code: 'COMPANY_GST_TYPE', rule_name: 'Company GST Type',
        field_name: 'gst_type', operator: '=', value_type: 'string', expected_value: 'GSTR3B',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational: GST status.'
    },
    {
        category_id: 5, rule_code: 'COMPANY_NAME_MATCH', rule_name: 'Company Name Match',
        field_name: 'salary_slip_company_name', operator: '=', value_type: 'string', expected_value: 'gst_match',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational: Company name consistency.'
    },
    {
        category_id: 5, rule_code: 'COMPANY_TURNOVER', rule_name: 'Company Turn Over',
        field_name: 'company_turnover', operator: '>=', value_type: 'number', expected_value: '3000000',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational: Company size.'
    },
    {
        category_id: 5, rule_code: 'SALARY_AMT_MATCH', rule_name: 'Salary Amount Match',
        field_name: 'salary_slip_amount', operator: '=', value_type: 'number', expected_value: 'aggregator_match',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational: Salary amount match.'
    },
    {
        category_id: 5, rule_code: 'SALARY_DATE_MATCH', rule_name: 'Salary Date Match',
        field_name: 'salary_slip_date', operator: '=', value_type: 'string', expected_value: 'aggregator_match',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational: Salary date match.'
    },
    {
        category_id: 5, rule_code: 'SALARY_OCR_INIT', rule_name: 'Salary OCR Initiated',
        field_name: 'salary_ocr_initiated', operator: '=', value_type: 'string', expected_value: 'Yes',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational: OCR status.'
    },

    // Category 6: CIBIL/Misc Criteria (9 Rules)
    {
        category_id: 6, rule_code: 'ACTIVE_LOAN', rule_name: 'Active Loan',
        field_name: 'active_loan', operator: '=', value_type: 'string', expected_value: 'No',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Ongoing loan detected.'
    },
    {
        category_id: 6, rule_code: 'BLACKLISTED_CUST', rule_name: 'Blacklisted Customer',
        field_name: 'black_list_response', operator: '=', value_type: 'string', expected_value: 'Clear',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Applicant is blacklisted.'
    },
    {
        category_id: 6, rule_code: 'REFERENCE_AVAIL', rule_name: 'Customer Reference Available',
        field_name: 'customer_reference_data', operator: '>=', value_type: 'number', expected_value: '1',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'At least 1 reference is required.'
    },
    {
        category_id: 6, rule_code: 'INTERNAL_DEDUPE', rule_name: 'Internal Dedupe',
        field_name: 'dedupe_match_count', operator: '<=', value_type: 'number', expected_value: '0',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational: Potential duplicate duplicate.'
    },
    {
        category_id: 6, rule_code: 'PINCODE_MATCH', rule_name: 'Pincode Matching',
        field_name: 'customer_residence_pincode', operator: '=', value_type: 'string', expected_value: 'customer_aadhaar_pincode',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational: Aadhaar and residence pincode mismatch.'
    },
    {
        category_id: 6, rule_code: 'ID_VARIATION_PAN', rule_name: 'ID Variation (PAN)',
        field_name: 'pan_variation_count', operator: '<=', value_type: 'number', expected_value: '1',
        is_mandatory: 1, failure_action: 'reject', failure_message: 'Excessive PAN variations detected.'
    },
    {
        category_id: 6, rule_code: 'BUREAU_INQUIRIES', rule_name: 'Inquiries in last 30 days',
        field_name: 'inquiries_last_1_months', operator: '<=', value_type: 'number', expected_value: '3',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'High credit inquiry count.'
    },
    {
        category_id: 6, rule_code: 'BUREAU_OVERDUE', rule_name: 'Overdue Accounts',
        field_name: 'over_due_accounts', operator: '<=', value_type: 'number', expected_value: '0',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Bureau reports overdue accounts.'
    },
    {
        category_id: 6, rule_code: 'BUREAU_SCORE', rule_name: 'CIBIL SCORE',
        field_name: 'bureau_score', operator: '>=', value_type: 'number', expected_value: '500',
        is_mandatory: 0, failure_action: 'warning', failure_message: 'Informational: Credit score check.'
    }
];

async function deployRobustBRE() {
    console.log('🚀 Starting Full BRE Robust Feature Deployment...');

    const connection = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASS || '',
        database: process.env.DB_NAME || 'beforesalary',
        multipleStatements: true
    });

    try {
        // Step 1: Run Schema Upgrade
        if (process.env.DB_REBUILD_MODE !== 'true') {
            console.log('📊 Step 1: Upgrading Database Schema...');
            const upgradeSqlPath = path.join(__dirname, '../migrations/022_bre_robust_schema_upgrade.sql');
            if (fs.existsSync(upgradeSqlPath)) {
                try {
                    const sql = fs.readFileSync(upgradeSqlPath, 'utf8');
                    await connection.query(sql);
                    console.log('✅ Schema upgrade successful.');
                } catch (err) {
                    // Ignore duplicate column errors or similar during rebuild/seed
                    if (err.code === 'ER_DUP_FIELDNAME' || err.code === 'ER_TABLE_EXISTS_ERROR') {
                        console.log('  ✔️  Schema already up-to-date.');
                    } else {
                        console.warn(`  ⚠️  Schema upgrade notice: ${err.message}`);
                    }
                }
            } else {
                console.warn('⚠️  Migration SQL not found, skipping schema upgrade.');
            }
        } else {
            console.log('📊 Step 1: Skipping Schema Upgrade (Handled by Rebuild Script)...');
        }

        // Step 2: Seed Categories and Rules
        console.log('🌱 Step 2: Seeding 43 rules across 6 categories...');
        await connection.query('SET FOREIGN_KEY_CHECKS = 0');
        await connection.query('TRUNCATE TABLE tbl_bre_rules');
        await connection.query('TRUNCATE TABLE tbl_bre_rule_categories');
        await connection.query('SET FOREIGN_KEY_CHECKS = 1');

        for (const cat of CATEGORIES) {
            await connection.query(
                'INSERT INTO tbl_bre_rule_categories (id, category_name, category_description, is_active) VALUES (?, ?, ?, 1)',
                [cat.id, cat.name, cat.description]
            );
        }

        for (const rule of RULES) {
            await connection.query(
                `INSERT INTO tbl_bre_rules 
                (category_id, rule_code, rule_name, field_name, operator, value_type, expected_value, is_mandatory, failure_action, failure_message, is_active) 
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
                [
                    rule.category_id, rule.rule_code, rule.rule_name, rule.field_name, 
                    rule.operator, rule.value_type, rule.expected_value, 
                    rule.is_mandatory, rule.failure_action, rule.failure_message
                ]
            );
        }
        console.log(`✅ Successfully seeded ${RULES.length} rules.`);

        // Step 3: Link rules to Default Policies
        console.log('🔗 Step 3: Linking rules to DEFAULT_ELIGIBILITY policy...');
        // Find existing default policies (from migrations)
        const [policies] = await connection.query('SELECT id, policy_code FROM tbl_bre_policies WHERE is_default = 1 OR policy_code = "DEFAULT_ELIGIBILITY"');
        const [newRules] = await connection.query('SELECT id FROM tbl_bre_rules');
        
        if (policies.length > 0 && newRules.length > 0) {
            // Clear existing links to avoid duplicates
            await connection.query('SET FOREIGN_KEY_CHECKS = 0');
            await connection.query('TRUNCATE TABLE tbl_bre_policy_rules');
            await connection.query('SET FOREIGN_KEY_CHECKS = 1');

            for (const policy of policies) {
                console.log(`  Linking rules to policy: ${policy.policy_code} (ID: ${policy.id})`);
                for (const rule of newRules) {
                    await connection.query(
                        'INSERT INTO tbl_bre_policy_rules (policy_id, rule_id, is_active) VALUES (?, ?, 1)',
                        [policy.id, rule.id]
                    );
                }
                console.log(`  ✅ Successfully linked ${newRules.length} rules to policy ${policy.policy_code}`);
            }
        } else {
            console.warn('⚠️  No default policies found to link rules to. Please ensure migrations have run.');
        }

        console.log('\n🎉 BRE Robust Feature Deployment completed successfully!');
    } catch (error) {
        console.error('❌ Deployment failed:', error.message);
        process.exit(1);
    } finally {
        await connection.end();
    }
}

deployRobustBRE();
