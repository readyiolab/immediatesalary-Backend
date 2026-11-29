/**
 * Centralized Database Table Names
 * Single source of truth — all services import from here.
 */
module.exports = {
    // Core user tables
    USERS: 'tbl_users',
    USER_PROFILES: 'tbl_user_profiles',
    OTPS: 'tbl_otps',
    REFRESH_TOKENS: 'tbl_refresh_tokens',

    // Loan tables
    LOAN_APPLICATIONS: 'tbl_loan_applications',
    // LOAN_PRODUCTS / FEE_STRUCTURES retired — dropped by migration 176; terms SSOT = CAM + loanTermsDefaults.js
    LOAN_AGREEMENTS: 'tbl_loan_agreements',
    APPLICATION_STEPS: 'tbl_application_steps',
    STATUS_HISTORY: 'tbl_application_status_history',
    APPLICATION_STAGE_EVENTS: 'tbl_application_stage_events',
    APPLICATION_CAM: 'tbl_application_cam',
    APPLICATION_CAM_VERSIONS: 'tbl_application_cam_versions',
    APPLICATION_REVIEW_ROUNDS: 'tbl_application_review_rounds',
    APPLICATION_STATUSES: 'tbl_application_statuses',
    IDENTIFIER_SEQUENCES: 'tbl_identifier_sequences',
    OFFER_REVISION_REQUESTS: 'tbl_offer_revision_requests',

    // KYC & verification tables
    EKYC_VERIFICATIONS: 'tbl_ekyc_verifications',
    SELFIE_UPLOADS: 'tbl_selfie_uploads',
    VIDEO_DECLARATIONS: 'tbl_video_declarations',
    VIDEO_DECLARATION_TOKENS: 'tbl_video_declaration_tokens',
    ESIGN_DOCUMENTS: 'tbl_esign_documents',
    MANDATE_REGISTRATIONS: 'tbl_mandate_registrations',
    RESIDENCE_PROOFS: 'tbl_residence_proofs',
    REFERENCE_DETAILS: 'tbl_reference_details',
    PAN_VERIFICATIONS: 'tbl_pan_verifications',
    VERIFICATION_AUDIT_LOGS: 'tbl_verification_audit_logs',

    // Financial tables
    DISBURSEMENTS: 'tbl_disbursements',
    DISBURSAL_SHEET_BATCHES: 'tbl_disbursal_sheet_batches',
    BULK_PUNCH_BATCHES: 'tbl_bulk_punch_batches',
    BULK_PUNCH_ITEMS: 'tbl_bulk_punch_items',
    REPAYMENTS: 'tbl_repayments',
    DISBURSAL_BANK_DETAILS: 'tbl_disbursal_bank_details',
    BANK_STATEMENTS: 'tbl_bank_statements',
    SALARY_SLIPS: 'tbl_salary_slips',
    PAYMENT_TRANSACTIONS: 'tbl_payment_transactions',

    // Document tables
    SETTINGS: 'tbl_settings',
    DOCUMENT_REMARKS: 'tbl_document_remarks',
    APPLICATION_OTHER_DOCUMENTS: 'tbl_application_other_documents',
    DOCUMENT_REQUESTS: 'tbl_document_requests',
    DOCUMENT_REQUEST_ITEMS: 'tbl_document_request_items',

    // Admin tables
    ADMINS: 'tbl_admins',
    ADMIN_PERMISSIONS: 'tbl_admin_permissions',
    ADMIN_ACTIVITY_LOGS: 'tbl_admin_activity_logs',
    ROLES: 'tbl_roles',
    ROLE_2FA_POLICIES: 'tbl_role_2fa_policies',
    ADMIN_RECOVERY_CODES: 'tbl_admin_recovery_codes',
    ADMIN_AUTH_CHALLENGES: 'tbl_admin_auth_challenges',
    AUTH_AUDIT_EVENTS: 'tbl_auth_audit_events',
    ADMIN_SESSIONS: 'tbl_admin_sessions',
    PERMISSIONS: 'tbl_permissions',
    ROLE_PERMISSIONS: 'tbl_role_permissions',
    ROLE_STATUS_ACCESS: 'tbl_role_status_access',

    // Referrals
    REFERRALS: 'tbl_referrals',
    EMPLOYEE_REFERRAL_LINKS: 'tbl_employee_referral_links',
    EMPLOYEE_REFERRAL_CLICKS: 'tbl_employee_referral_clicks',

    // BRE tables
    BRE_RULES: 'tbl_bre_rules',
    BRE_CATEGORIES: 'tbl_bre_rule_categories',
    BRE_EVALUATIONS: 'tbl_bre_evaluations',
    BRE_RULE_HISTORY: 'tbl_bre_rule_history',
    BRE_POLICIES: 'tbl_bre_policies',
    BRE_POLICY_RULES: 'tbl_bre_policy_rules',
    BRE_SIMULATIONS: 'tbl_bre_simulations',
    BRE_FIELDS: 'tbl_bre_fields_master',
    BRE_RULE_VERSIONS: 'tbl_bre_rule_versions',
    CIBIL_REPORTS: 'tbl_cibil_reports',
    VIO_CIBIL_REPORTS: 'tbl_vio_cibil_reports',
    BLOCKED_LOCATIONS: 'tbl_blocked_locations',
    CITY_SOURCING_CONFIG: 'tbl_city_sourcing_config',
    BLACKLISTED_CUSTOMERS: 'tbl_blacklisted_customers',

    // Collection tables
    COLLECTION_REMARKS: 'tbl_collection_remarks',
    COLLECTION_FOLLOWUPS: 'tbl_collection_followups',
    COLLECTION_PUNCHES: 'tbl_collection_punches',
    CREDIT_MANAGER_BUCKETS: 'tbl_credit_manager_buckets',
    CREDIT_ALLOCATION_HISTORY: 'tbl_credit_allocation_history',
    CALL_LOGS: 'tbl_call_logs',
    REMINDER_LOGS: 'tbl_reminder_logs',
    BUREAU_EXPORTS: 'tbl_bureau_exports',
    SETTLEMENT_REQUESTS: 'tbl_settlement_requests',
    PENALTY_WAIVERS: 'tbl_penalty_waivers',
    CIBIL_CODE_MAPPINGS: 'tbl_cibil_code_mappings',
    CIBIL_REPORTING_CYCLES: 'tbl_cibil_reporting_cycles',
    CIBIL_CYCLE_ACCOUNTS: 'tbl_cibil_cycle_accounts',
    CIBIL_VALIDATION_ERRORS: 'tbl_cibil_validation_errors',
    CIBIL_SUBMISSIONS: 'tbl_cibil_submissions',

    // Risk & audit tables
    RISK_EVENTS: 'tbl_risk_events',
    BLOCKED_IDENTIFIERS: 'tbl_blocked_identifiers',
    USER_ACTIVITY: 'tbl_user_activity_logs',
    AUDIT_LOGS: 'tbl_audit_logs',
    FRAUD_ASSESSMENTS: 'tbl_fraud_assessments',
    FRAUD_REVIEW_ACTIONS: 'tbl_fraud_review_actions',
    IDENTITY_FINGERPRINTS: 'tbl_identity_fingerprints',
    IDENTITY_OBSERVATIONS: 'tbl_identity_observations',

    // Reconciliation
    RECONCILIATION_BATCHES: 'tbl_reconciliation_batches',
    RECONCILIATION_ITEMS: 'tbl_reconciliation_items',

    // BRE credit decision graph
    BRE_PARTNER_CONFIG: 'tbl_bre_partner_config',
    AA_CONSENT_SESSIONS: 'tbl_aa_consent_sessions',
    AA_PERIODIC_FETCHES: 'tbl_aa_periodic_fetches',
    BRE_CREDIT_RUNS: 'tbl_bre_credit_runs',
    DIGITAP_WEBHOOK_EVENTS: 'tbl_digitap_webhook_events',
    CREDIT_ML_LABELS: 'tbl_credit_ml_labels',

    // Income-Bureau eligibility engine
    LOAN_ELIGIBILITY_ASSESSMENT: 'tbl_loan_eligibility_assessment',
    LOAN_ELIGIBILITY_AUDIT_LOG: 'tbl_loan_eligibility_audit_log',

    // Payday underwriting engine (advisory; does not replace BRE / CAM)
    UW_RULE_SETS: 'tbl_uw_rule_sets',
    UW_RULES: 'tbl_uw_rules',
    UW_POLICY_MATRIX: 'tbl_uw_policy_matrix',
    UW_LIMIT_LADDER: 'tbl_uw_limit_ladder',
    UW_REASON_CODES: 'tbl_uw_reason_codes',
    UW_BUREAU_SNAPSHOTS: 'tbl_uw_bureau_snapshots',
    UW_AA_SNAPSHOTS: 'tbl_uw_aa_snapshots',
    UW_DECISIONS: 'tbl_uw_decisions',
    UW_DECISION_OVERRIDES: 'tbl_uw_decision_overrides',
    UW_OVERRIDE_AUTHORITY: 'tbl_uw_override_authority',

    DOCUMENT_ZIP_JOBS: 'tbl_document_zip_jobs',

    // eNACH collection center
    ENACH_COLLECTION_SETTINGS: 'tbl_enach_collection_settings',
    ENACH_COLLECTION_ALERTS: 'tbl_enach_collection_alerts',

    // Enterprise collection extensions
    COLLECTION_TARGETS: 'tbl_collection_targets',
    COLLECTION_CUSTOMER_RISK: 'tbl_collection_customer_risk',
};
