-- Migration 173: Restore Credit Manager assignments for applications returned by Underwriter
-- When an underwriter returns an application, it should remain assigned to the Credit Manager who worked on it.

UPDATE tbl_loan_applications la
JOIN (
  SELECT arr.application_id, arr.actor_admin_id
  FROM tbl_application_review_rounds arr
  JOIN (
    SELECT application_id, MAX(id) AS max_id
    FROM tbl_application_review_rounds
    WHERE from_role = 'credit_manager' AND actor_admin_id IS NOT NULL
    GROUP BY application_id
  ) latest ON arr.id = latest.max_id
  JOIN tbl_admins a ON a.id = arr.actor_admin_id AND a.status = 'active'
  JOIN tbl_roles r ON a.role_id = r.id AND r.role_code = 'credit_manager'
) cm_source ON cm_source.application_id = la.id
SET la.credit_assigned_to = cm_source.actor_admin_id,
    la.credit_assigned_at = COALESCE(la.credit_assigned_at, NOW()),
    la.credit_bucket = 'sanctional'
WHERE la.application_status = 'returned_to_credit_manager'
  AND (la.credit_assigned_to IS NULL OR la.credit_assigned_to = 0);

UPDATE tbl_loan_applications la
JOIN (
  SELECT cah.loan_application_id, cah.new_admin_id
  FROM tbl_credit_allocation_history cah
  JOIN (
    SELECT loan_application_id, MAX(id) AS max_id
    FROM tbl_credit_allocation_history
    WHERE new_admin_id IS NOT NULL
    GROUP BY loan_application_id
  ) latest ON cah.id = latest.max_id
  JOIN tbl_admins a ON a.id = cah.new_admin_id AND a.status = 'active'
  JOIN tbl_roles r ON a.role_id = r.id AND r.role_code = 'credit_manager'
) hist_source ON hist_source.loan_application_id = la.id
SET la.credit_assigned_to = hist_source.new_admin_id,
    la.credit_assigned_at = COALESCE(la.credit_assigned_at, NOW()),
    la.credit_bucket = 'sanctional'
WHERE la.application_status = 'returned_to_credit_manager'
  AND (la.credit_assigned_to IS NULL OR la.credit_assigned_to = 0);
