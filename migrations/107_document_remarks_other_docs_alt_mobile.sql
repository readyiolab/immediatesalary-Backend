-- 107: Document remarks, other documents, alternate mobile

CREATE TABLE IF NOT EXISTS `tbl_document_remarks` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `loan_application_id` INT NOT NULL,
  `document_category` VARCHAR(64) NOT NULL COMMENT 'salary_slip|bank_statement|residence_proof|other|identity',
  `document_id` INT NOT NULL,
  `remark` TEXT NOT NULL,
  `admin_id` INT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_doc_remarks_app` (`loan_application_id`),
  KEY `idx_doc_remarks_doc` (`document_category`, `document_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `tbl_application_other_documents` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `loan_application_id` INT NOT NULL,
  `document_label` VARCHAR(255) NULL,
  `document_url` TEXT NOT NULL,
  `file_format` VARCHAR(64) NULL,
  `uploaded_by` INT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_other_docs_app` (`loan_application_id`),
  KEY `idx_other_docs_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_user_profiles'
    AND COLUMN_NAME = 'alternate_mobile'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_user_profiles` ADD COLUMN `alternate_mobile` VARCHAR(15) NULL AFTER `mobile`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_salary_slips'
    AND COLUMN_NAME = 'uploaded_by'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_salary_slips` ADD COLUMN `uploaded_by` INT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'tbl_salary_slips'
    AND COLUMN_NAME = 'source'
);
SET @sql := IF(
  @col_exists = 0,
  'ALTER TABLE `tbl_salary_slips` ADD COLUMN `source` VARCHAR(32) NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
