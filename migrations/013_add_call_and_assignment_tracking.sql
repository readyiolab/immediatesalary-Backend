-- Migration: Add call and assignment tracking to tbl_loan_applications
-- This file adds assigned_at, last_call_at, last_call_status, call_attempts, and follow_up_date.

ALTER TABLE `tbl_loan_applications`
ADD COLUMN `assigned_at` datetime DEFAULT NULL AFTER `assigned_to`,
ADD COLUMN `last_call_at` datetime DEFAULT NULL AFTER `assigned_at`,
ADD COLUMN `last_call_status` varchar(50) DEFAULT NULL AFTER `last_call_at`,
ADD COLUMN `call_attempts` int DEFAULT 0 AFTER `last_call_status`,
ADD COLUMN `follow_up_date` datetime DEFAULT NULL AFTER `call_attempts`;
