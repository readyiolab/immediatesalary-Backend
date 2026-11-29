-- =============================================================================
-- Digitap DigiLocker — find leads that completed Aadhaar but never got PAN
--
-- WHY
--   Before Digitap enabled PULL_ALL_DOCS on production, DigiLocker returned
--   Aadhaar only. Those applications have eKYC verified but no PANCR document,
--   so PAN was never auto-verified.
--
-- WHAT TO DO WITH THE RESULT
--   1. Open the application in Admin -> Application -> KYC tab.
--   2. Click "Re-run DigiLocker (PAN)" on the Aadhaar tile. This sends a fresh
--      DigiLocker link (and emails it if the customer has an email on file).
--   3. Ask the customer to consent to BOTH Aadhaar and PAN on the DigiLocker
--      screen.
--   4. Confirm the webhook landed:
--        pm2 logs fintech-api | grep -i "Digitap DigiLocker Webhook"
--      Expect: status=Success, then the PAN tile shows "Verified via DigiLocker".
--   5. Only fall back to "Mark PAN verified" if the customer cannot complete
--      DigiLocker again.
--
-- This script is READ-ONLY. It makes no changes.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Leads with Aadhaar verified but PAN not sourced from DigiLocker
-- -----------------------------------------------------------------------------
SELECT
  la.id                        AS application_id,
  la.lead_id,
  la.application_status,
  u.customer_code,
  u.email,
  ev.digilocker_code           AS digilocker_txn,
  ev.verification_status       AS ekyc_status,
  ev.verified_at               AS ekyc_verified_at,
  up.pancard,
  up.pancard_verified,
  pv.wf_source                 AS pan_source,
  pv.wf_status                 AS pan_wf_status,
  CASE
    WHEN up.pancard_verified = 1 THEN 'PAN verified (check pan_source)'
    ELSE 'PAN missing - re-run DigiLocker'
  END                          AS action
FROM tbl_loan_applications la
JOIN tbl_users u              ON u.id = la.user_id
JOIN tbl_ekyc_verifications ev ON ev.user_id = la.user_id
LEFT JOIN tbl_user_profiles up ON up.user_id = la.user_id
LEFT JOIN tbl_pan_verifications pv
       ON pv.id = (
            SELECT id FROM tbl_pan_verifications
            WHERE user_id = la.user_id
            ORDER BY id DESC
            LIMIT 1
          )
WHERE ev.verification_status = 'verified'
  AND la.application_status NOT IN ('rejected', 'offer_rejected', 'closed')
  AND (
        up.pancard_verified IS NULL
     OR up.pancard_verified <> 1
     OR pv.wf_source IS NULL
     OR UPPER(pv.wf_source) <> 'DIGITAP_DIGILOCKER'
      )
ORDER BY ev.verified_at DESC;

-- -----------------------------------------------------------------------------
-- Which DigiLocker documents were actually stored for one application
-- Replace the lead_id before running.
-- -----------------------------------------------------------------------------
-- SELECT
--   la.lead_id,
--   ev.digilocker_code,
--   JSON_EXTRACT(ev.verification_response, '$.storedDocs') AS stored_docs
-- FROM tbl_loan_applications la
-- JOIN tbl_ekyc_verifications ev ON ev.user_id = la.user_id
-- WHERE la.lead_id = 'LM000001';
