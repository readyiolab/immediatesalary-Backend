const db = require('../../config/database');
const TABLES = require('../../config/tables');

const ESIGN_COMPLETE_SQL = `(
  LOWER(COALESCE(la.esign_status, '')) IN ('signed', 'completed')
  OR EXISTS (
    SELECT 1 FROM ${TABLES.ESIGN_DOCUMENTS} ed
    WHERE ed.loan_application_id = la.id
      AND ed.document_type IN ('loan_agreement', 'combined_agreement')
      AND LOWER(COALESCE(ed.esign_status, '')) IN ('signed', 'completed', 'success')
  )
)`;

function isEsignComplete(application) {
  const applicationStatus = String(application?.esign_status || '').toLowerCase();
  const hasSignedDocument =
    application?.has_signed_esign === true ||
    Number(application?.has_signed_esign) === 1;
  return (
    ['signed', 'completed'].includes(applicationStatus) ||
    hasSignedDocument
  );
}

async function hasCompletedEsign(application) {
  if (isEsignComplete(application)) return true;
  if (!application?.id) return false;

  const signedDocument = await db.select(
    TABLES.ESIGN_DOCUMENTS,
    'id',
    `loan_application_id = ? AND document_type IN (?, ?)
      AND LOWER(COALESCE(esign_status, '')) IN (?, ?, ?)`,
    [application.id, 'loan_agreement', 'combined_agreement', 'signed', 'completed', 'success']
  );
  return Boolean(signedDocument);
}

async function assertEsignCompleted(application) {
  if (!(await hasCompletedEsign(application))) {
    throw new Error(
      'Customer must sign the loan agreement before the application can be queued, exported, or disbursed.'
    );
  }
}

module.exports = {
  ESIGN_COMPLETE_SQL,
  isEsignComplete,
  hasCompletedEsign,
  assertEsignCompleted,
};
