# Credit Feature Vector Engine (504 features)

Deterministic feature engineering for LendigoMicrocare credit decisioning:
**300 bank-statement features + 204 bureau features**.

## Schema

- Source of truth: [`modules/credit-decision/features/featureSchema.js`](../modules/credit-decision/features/featureSchema.js)
- `FEATURE_SCHEMA_VERSION = v1`
- Exactly 504 unique names (`assertSchemaIntegrity()`)

Regenerate from the parsed guide JSON:

```bash
node scripts/generate-feature-schema.js
```

## Pipeline

```
Digitap CRIF / tbl_cibil_reports
  → cibilNormalizer (rich scalars + tradelines)
  → bureauFeatureExtractor (204)

Digitap Bank AA type1 JSON (banks[].accounts[].transactions)
  → digitapAaType1Mapper → analyser-shaped summary/monthly_breakup
  → bankFeatureExtractor (300)
  → digitapBankReportNormalizer thin aaReport subset
  (set DIGITAP_BANK_MAPPING_ENABLED=false to force Stage-1 persist-only)

Both → featureTransforms (ordinal encode; no decision-time imputation)
     → compositeScores (276–285 + interactions 286–295)
     → buildFeatureVector (featureMapper)
     → criticalRiskOverrides (Step 6)
     → tieredRuleEngine T0–T6
     → persist features_snapshot on tbl_bre_credit_runs
```

## Rollout (`feature_vector_v2` in defaultBreConfig.json)

| Mode | Config | Behaviour |
|------|--------|-----------|
| Shadow (default) | `enabled: true, shadow: true, enforce: false` | Compute + persist vector & overrides; **live verdict unchanged** by overrides |
| Enforce | `enforce: true` | Overrides bind: AUTO_DECLINE → REJECTED, MANUAL_REVIEW → MANUAL_REVIEW |
| Legacy | `enabled: false` | Thin ~59-feature mapper only |

## Critical overrides (Step 6)

Configurable under `critical_overrides` in BRE config.

**AUTO_DECLINE** when:

- `collection_flag == 1` OR
- `chronic_overdraft_flag == 1` OR
- (`excessive_payday_flag == 1` AND `fraud_high_severity_count > 0`) OR
- (`circular_high_risk_flag == 1` AND `salary_ghost_flag == 1`)

**MANUAL_REVIEW** when:

- `foir > 0.55` OR
- `payday_loan_lender_count > 3` OR
- (`zero_savings_flag == 1` AND `high_foir_flag == 1`) OR
- `salary_cv > 0.40`

Overrides only fire when feature availability is `mapped` or `derived`.

## Persistence (migration 087)

`tbl_bre_credit_runs` columns:

- `features_snapshot` LONGTEXT
- `feature_availability` LONGTEXT
- `feature_schema_version` VARCHAR(16)
- `override_action` / `override_reasons`

Plus `tbl_credit_ml_labels` for offline default labels (90+ DPD @ 12 months).

```bash
npm run migrate
```

Boot-time [`utils/infra/schemaDriftGuard.js`](../utils/infra/schemaDriftGuard.js) warns if Digitap/eligibility/feature columns are missing. Set `SCHEMA_DRIFT_FAIL_HARD=true` to fail closed.

## Training export

```bash
node scripts/export-credit-training-data.js --out=./exports/credit_training.csv
```

Applies median imputation, p99 capping, and `log1p` on money columns **only in the export path**. Live decisions never silently impute.

## Staff UI

AA / Bank and CRIF tabs show a compact risk panel (override action, composite scores, mapped-vs-total coverage) from the latest credit run’s `suggested_terms` / engine payload. No raw unmasked bureau/bank payloads.

## Tests

```bash
npm test -- tests/creditFeatureVector.test.js
```

Covers schema integrity, extractor counts, zero-division guards, ordinal encoding, each override branch, and shadow `buildFeatureVector`.
