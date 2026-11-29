-- Correct BRE Rule Mappings for Verified Gates
-- remaps rules to correct facts for Penny Drop, DOB match and PAN verification

UPDATE tbl_bre_rules 
SET field_name = 'bank_verified' 
WHERE rule_code = 'BANK_ACCOUNT_VERIFY';

UPDATE tbl_bre_rules 
SET field_name = 'dob_match' 
WHERE rule_code = 'DOB_VERIFY';

UPDATE tbl_bre_rules 
SET field_name = 'pan_verified' 
WHERE rule_code = 'PAN_NSDL';
