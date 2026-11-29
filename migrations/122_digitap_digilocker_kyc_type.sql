-- Digitap DigiLocker KYC: allow kyc_type = 'digitap'
ALTER TABLE `tbl_ekyc_verifications`
  MODIFY COLUMN `kyc_type` ENUM('digilocker','aadhaar_otp','manual','digio','digitap')
  DEFAULT 'digilocker';
