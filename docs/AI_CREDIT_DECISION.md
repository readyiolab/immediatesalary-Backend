# Generative AI (removed)

OpenAI / OpenRouter generative AI has been **removed** from this backend (packages, `/api/v1/ai` routes, LLM CIBIL/bank fallbacks).

Credit decisions are **rule-based BRE** plus Income-Bureau eligibility — not LLM.

See:

- **[BRE_CREDIT_DECISION.md](./BRE_CREDIT_DECISION.md)** — CIBIL + AA credit-decision pipeline (plain async runner)
- **[INCOME_BUREAU_ELIGIBILITY.md](./INCOME_BUREAU_ELIGIBILITY.md)** — ICR / bureau eligibility engine

Audit of credit runs is in `tbl_bre_credit_runs`. The legacy `tbl_ai_credit_decisions` table is dropped by migration `083_drop_ai_credit_decisions.sql`.
