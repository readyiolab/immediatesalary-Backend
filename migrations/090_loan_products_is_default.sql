-- Allow multiple active products; mark one as default for new applications
ALTER TABLE `tbl_loan_products`
  ADD COLUMN `is_default` TINYINT(1) NOT NULL DEFAULT 0 AFTER `is_active`;

-- Prefer the currently active product (lowest id) as default when none set
UPDATE `tbl_loan_products`
SET `is_default` = 1
WHERE `id` = (
  SELECT id FROM (
    SELECT `id` FROM `tbl_loan_products` WHERE `is_active` = 1 ORDER BY `id` ASC LIMIT 1
  ) AS t
);
