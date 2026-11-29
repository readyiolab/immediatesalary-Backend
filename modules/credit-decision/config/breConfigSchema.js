const { z } = require('zod');

const loanLimitSchema = z.object({
  max_amount: z.number(),
  roi_annual_pct: z.number(),
  tenure_months_max: z.number(),
  requires_guarantor: z.boolean().optional(),
});

const BreConfigSchema = z.object({
  nbfc_id: z.string().min(1),
  nbfc_name: z.string().min(1),
  version: z.string().min(1),
  effective_from: z.string().optional(),
  rule_pack: z.string().default('creditDecisionRules.json'),
  cibil_thresholds: z.object({
    excellent_min: z.number().default(750),
    medium_min: z.number().default(650),
    reject_below: z.number().default(600),
    new_to_credit_allowed: z.boolean().default(true),
  }),
  bureau_red_flags: z.object({
    max_dpd_30_count: z.number().default(2),
    max_dpd_90_count: z.number().default(0),
    max_active_loans: z.number().default(4),
    max_enquiries_last_90_days: z.number().default(5),
    settlement_or_writeoff_lookback_months: z.number().default(36),
  }).optional(),
  aa_rules: z.object({
    required_for_bands: z.array(z.enum(['excellent', 'medium', 'low_exception'])).default(['medium', 'low_exception']),
    consent_timeout_minutes: z.number().default(30),
    lookback_months: z.number().default(6),
    min_avg_balance: z.number().default(2000),
    max_bounce_count: z.number().default(3),
    max_negative_balance_days: z.number().default(5),
    min_salary_credit_consistency_pct: z.number().default(70),
    flagged_transaction_categories: z.array(z.string()).default([]),
  }),
  score_blend: z.object({
    bank_statement_weight: z.number().default(0.6),
    bureau_weight: z.number().default(0.4),
  }).optional(),
  tiered_engine: z.object({
    enabled: z.boolean().default(true),
    cibil_only_fast_track_min_score: z.number().default(750),
    composite_approve_min: z.number().default(70),
    composite_review_min: z.number().default(50),
  }).optional(),
  loan_limits: z.object({
    excellent: loanLimitSchema.optional(),
    medium_clean_aa: loanLimitSchema.optional(),
    medium_borderline_aa: loanLimitSchema.optional(),
  }).optional(),
  reject_rules: z.object({
    cibil_below_reject_threshold: z.boolean().default(true),
    active_npa_flag: z.boolean().default(true),
    fraud_watchlist_hit: z.boolean().default(true),
    aa_bounce_exceeds_max: z.boolean().default(true),
    aa_negative_balance_exceeds_max: z.boolean().default(true),
  }).optional(),
  manual_review_triggers: z.object({
    cibil_in_medium_band_with_borderline_aa: z.boolean().default(true),
    flagged_transaction_category_found: z.boolean().default(true),
    low_cibil_but_clean_aa_exception: z.boolean().default(true),
    income_declared_vs_aa_mismatch_pct: z.number().default(30),
  }).optional(),
});

module.exports = { BreConfigSchema };
