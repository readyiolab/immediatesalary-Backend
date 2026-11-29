-- Migration 083: Drop unused generative-AI credit decision table
-- Credit audit lives in tbl_bre_credit_runs; no application code writes tbl_ai_credit_decisions

DROP TABLE IF EXISTS `tbl_ai_credit_decisions`;
