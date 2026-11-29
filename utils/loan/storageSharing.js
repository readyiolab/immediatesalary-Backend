/**
 * Reloan carry-forward copies point at the same stored file as the original row.
 * A file may only be deleted from storage when no other document row still uses it.
 */
const db = require('../../config/database');
const TABLES = require('../../config/tables');
const s3Service = require('../../services/infra/s3Service');

/**
 * Checks whether an S3 storage file (by URL or key) is shared with any other document row.
 * @param {string} fileRef storage key or full URL
 * @param {{ table?: string, excludeId?: number }} [options] row being replaced/deleted, which does not count
 */
async function isStorageObjectShared(fileRef, { table = null, excludeId = null } = {}) {
  if (!fileRef || typeof fileRef !== 'string') return false;

  const trimmed = fileRef.trim();
  if (!trimmed) return false;

  const key = s3Service.resolveObjectKey(trimmed);

  const targets = [
    {
      table: TABLES.RESIDENCE_PROOFS || 'tbl_residence_proofs',
      urlCol: 'document_url',
      keyCol: 'cloudinary_public_id',
    },
    {
      table: TABLES.BANK_STATEMENTS || 'tbl_bank_statements',
      urlCol: 'statement_url',
      keyCol: 'cloudinary_public_id',
    },
    {
      table: TABLES.SALARY_SLIPS || 'tbl_salary_slips',
      urlCol: 'file_url',
      keyCol: 'cloudinary_public_id',
    },
    {
      table: TABLES.APPLICATION_OTHER_DOCUMENTS || 'tbl_application_other_documents',
      urlCol: 'document_url',
      keyCol: null,
    },
    {
      table: TABLES.DOCUMENT_REQUEST_ITEMS || 'tbl_document_request_items',
      urlCol: 'document_url',
      keyCol: null,
    },
  ];

  for (const t of targets) {
    const isCurrentTable = t.table === table;
    const conditions = [];
    const params = [];

    if (t.urlCol) {
      conditions.push(`${t.urlCol} = ?`);
      params.push(trimmed);
      if (key && key !== trimmed) {
        conditions.push(`${t.urlCol} LIKE ?`);
        params.push(`%${key}%`);
      }
    }

    if (t.keyCol) {
      conditions.push(`${t.keyCol} = ?`);
      params.push(trimmed);
      if (key && key !== trimmed) {
        conditions.push(`${t.keyCol} = ?`);
        params.push(key);
      }
    }

    if (conditions.length === 0) continue;

    let sql = `SELECT id FROM ${t.table} WHERE (${conditions.join(' OR ')})`;
    if (isCurrentTable && excludeId != null) {
      sql += ' AND id != ?';
      params.push(excludeId);
    }
    sql += ' LIMIT 1';

    try {
      const row = await db.query(sql, params);
      if (row) return true;
    } catch {
      // Table may not exist yet in test/dev, continue
    }
  }

  return false;
}

module.exports = { isStorageObjectShared };
