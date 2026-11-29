-- Remove Cash Till and Field Visit GPS tables if migration 196 already created them.

DROP TABLE IF EXISTS `tbl_collection_cash_entries`;
DROP TABLE IF EXISTS `tbl_collection_visits`;
