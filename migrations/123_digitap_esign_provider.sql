-- Digitap Digi-Sign: allow esign_provider = 'digitap'
ALTER TABLE `tbl_esign_documents`
  MODIFY COLUMN `esign_provider` ENUM('digio','esign_direct','digitap')
  DEFAULT 'digio';
