-- Migration: Restore missing columns to tbl_loan_applications
-- This file adds columns that were missing from our last base schema sync.

ALTER TABLE `tbl_loan_applications`
ADD COLUMN `is_fraud_flag` tinyint(1) DEFAULT 0 AFTER `application_status`,
ADD COLUMN `customer_status` varchar(50) DEFAULT 'draft' AFTER `admin_remarks`,
ADD COLUMN `internal_status` varchar(50) DEFAULT 'draft' AFTER `customer_status`,
ADD COLUMN `assigned_to` int(11) DEFAULT NULL AFTER `internal_status`,
ADD COLUMN `rejection_reason` text DEFAULT NULL AFTER `assigned_to`,
ADD COLUMN `disbursed_at` datetime DEFAULT NULL AFTER `approved_at`,
ADD COLUMN `closed_at` datetime DEFAULT NULL AFTER `disbursed_at`,
ADD COLUMN `noc_url` varchar(255) DEFAULT NULL AFTER `closed_at`,
ADD COLUMN `bre_decision` enum('auto_approved','manual_review','auto_rejected') DEFAULT NULL AFTER `updated_at`,
ADD COLUMN `bre_approval_score` decimal(5,2) DEFAULT 0.00 AFTER `bre_decision`,
ADD COLUMN `bre_risk_score` decimal(5,2) DEFAULT 0.00 AFTER `bre_approval_score`,
ADD COLUMN `offer_sent_at` timestamp NULL DEFAULT NULL AFTER `approved_interest_rate`,
ADD COLUMN `offer_token` varchar(100) DEFAULT NULL AFTER `offer_sent_at`,
ADD COLUMN `offer_accepted_at` timestamp NULL DEFAULT NULL AFTER `offer_token`,
ADD COLUMN `video_declaration_url` varchar(500) DEFAULT NULL AFTER `offer_accepted_at`,
ADD COLUMN `esign_status` enum('pending','completed','failed') DEFAULT 'pending' AFTER `video_declaration_url`,
ADD COLUMN `mandate_status` enum('pending','registered','failed') DEFAULT 'pending' AFTER `esign_status`,
ADD COLUMN `mandate_type` enum('upi_autopay','nach','none') DEFAULT 'none' AFTER `mandate_status`,
ADD COLUMN `esign_completed_at` datetime DEFAULT NULL AFTER `mandate_type`,
ADD COLUMN `requested_amount` decimal(10,2) DEFAULT 0.00 AFTER `esign_completed_at`,
ADD COLUMN `video_verified_at` datetime DEFAULT NULL AFTER `requested_amount`;
