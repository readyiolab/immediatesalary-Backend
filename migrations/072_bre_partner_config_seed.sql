-- Seed default BRE partner config (idempotent)
INSERT INTO tbl_bre_partner_config (nbfc_id, version, effective_from, config_json, is_active)
SELECT
  'LENDIGO_MICROCARE',
  'v1.0',
  '2026-06-01',
  JSON_OBJECT(
    'nbfc_id', 'LENDIGO_MICROCARE',
    'nbfc_name', 'Lendigo Microcare',
    'version', 'v1.0',
    'effective_from', '2026-06-01',
    'cibil_thresholds', JSON_OBJECT(
      'excellent_min', 750,
      'medium_min', 650,
      'reject_below', 600,
      'new_to_credit_allowed', true
    ),
    'bureau_red_flags', JSON_OBJECT(
      'max_dpd_30_count', 2,
      'max_dpd_90_count', 0,
      'max_active_loans', 4,
      'max_enquiries_last_90_days', 5,
      'settlement_or_writeoff_lookback_months', 36
    ),
    'aa_rules', JSON_OBJECT(
      'required_for_bands', JSON_ARRAY('medium', 'low_exception'),
      'consent_timeout_minutes', 30,
      'lookback_months', 6,
      'min_avg_balance', 1500,
      'max_bounce_count', 3,
      'max_negative_balance_days', 5,
      'min_salary_credit_consistency_pct', 70,
      'flagged_transaction_categories', JSON_ARRAY('gambling', 'betting', 'crypto_high_frequency')
    ),
    'loan_limits', JSON_OBJECT(
      'excellent', JSON_OBJECT('max_amount', 300000, 'roi_annual_pct', 13, 'tenure_months_max', 24),
      'medium_clean_aa', JSON_OBJECT('max_amount', 150000, 'roi_annual_pct', 18, 'tenure_months_max', 18),
      'medium_borderline_aa', JSON_OBJECT('max_amount', 50000, 'roi_annual_pct', 24, 'tenure_months_max', 12, 'requires_guarantor', true)
    ),
    'reject_rules', JSON_OBJECT(
      'cibil_below_reject_threshold', true,
      'active_npa_flag', true,
      'fraud_watchlist_hit', true,
      'aa_bounce_exceeds_max', true,
      'aa_negative_balance_exceeds_max', true
    ),
    'manual_review_triggers', JSON_OBJECT(
      'cibil_in_medium_band_with_borderline_aa', true,
      'flagged_transaction_category_found', true,
      'low_cibil_but_clean_aa_exception', true,
      'income_declared_vs_aa_mismatch_pct', 30
    )
  ),
  1
FROM DUAL
WHERE NOT EXISTS (
  SELECT 1 FROM tbl_bre_partner_config WHERE nbfc_id = 'LENDIGO_MICROCARE' AND version = 'v1.0'
);
