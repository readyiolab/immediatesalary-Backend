-- Fix: Settlement closed loans must not have NOC status, NOC URL, or NOC eligible date.
-- In standard lending / banking practices, an NOC (No Objection / No Dues Certificate)
-- is only issued for loans closed via full repayment, not for settled loans.
-- Settled loans receive an official Settlement Letter instead.

UPDATE `tbl_loan_applications`
SET `noc_status` = 'none',
    `noc_url` = NULL,
    `noc_eligible_at` = NULL,
    `noc_issued_at` = NULL
WHERE `application_status` = 'settlement_closed';
