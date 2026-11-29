const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { APPLICATION_STATUS } = require('../../../../config/constants');

const BUCKET_CODES = ['fresh', 'repeat', 'sanctional'];

const BUCKET_COLUMN = {
  fresh: 'bucket_fresh',
  repeat: 'bucket_repeat',
  sanctional: 'bucket_sanctional',
};

async function isRepeatCustomer(userId, beforeCreatedAt = null) {
  const params = [userId];
  let dateFilter = '';
  if (beforeCreatedAt) {
    dateFilter = ' AND prior.created_at < ?';
    params.push(beforeCreatedAt);
  }
  const row = await db.query(
    `SELECT 1 AS hit
     FROM ${TABLES.LOAN_APPLICATIONS} prior
     WHERE prior.user_id = ?
       AND prior.application_status IN ('disbursed', 'closed')
       ${dateFilter}
     LIMIT 1`,
    params
  );
  return !!row?.hit;
}

async function classifyCreditBucketForApplication(applicationId) {
  const app = await db.query(
    `SELECT id, user_id, application_status, created_at
     FROM ${TABLES.LOAN_APPLICATIONS}
     WHERE id = ?`,
    [applicationId]
  );
  if (!app) throw new Error('Application not found');
  const repeat = await isRepeatCustomer(app.user_id, app.created_at);
  return resolveBucketFromFlags(String(app.application_status || '').toLowerCase(), repeat);
}

async function classifyCreditBucket(application) {
  const status = String(application.application_status || '').toLowerCase();
  return resolveBucketFromFlags(status, application.is_repeat_customer);
}

function resolveBucketFromFlags(status, isRepeat) {
  if (status === APPLICATION_STATUS.RETURNED_TO_CREDIT_MANAGER) {
    return 'sanctional';
  }
  return isRepeat ? 'repeat' : 'fresh';
}

async function persistCreditBucket(applicationId, bucketCode) {
  if (!BUCKET_CODES.includes(bucketCode)) {
    throw new Error(`Invalid credit bucket: ${bucketCode}`);
  }
  await db.update(
    TABLES.LOAN_APPLICATIONS,
    { credit_bucket: bucketCode, updated_at: new Date() },
    'id = ?',
    [applicationId]
  );
  return bucketCode;
}

async function classifyAndPersistCreditBucket(applicationId) {
  const bucket = await classifyCreditBucketForApplication(applicationId);
  await persistCreditBucket(applicationId, bucket);
  return bucket;
}

async function bulkClassifyAndPersist(applicationIds) {
  const ids = (applicationIds || []).map(Number).filter(Boolean);
  if (!ids.length) return {};
  const apps = await db.queryAll(
    `SELECT la.id, la.user_id, la.application_status, la.created_at, la.credit_bucket,
            EXISTS(
              SELECT 1 FROM ${TABLES.LOAN_APPLICATIONS} prior
              WHERE prior.user_id = la.user_id
                AND prior.application_status IN ('disbursed', 'closed')
                AND prior.created_at < la.created_at
            ) AS is_repeat_customer
     FROM ${TABLES.LOAN_APPLICATIONS} la
     WHERE la.id IN (${ids.map(() => '?').join(',')})`,
    ids
  );
  const bucketById = {};
  for (const app of apps || []) {
    if (app.credit_bucket) {
      bucketById[app.id] = app.credit_bucket;
      continue;
    }
    const bucket = resolveBucketFromFlags(String(app.application_status || '').toLowerCase(), !!app.is_repeat_customer);
    bucketById[app.id] = bucket;
    await persistCreditBucket(app.id, bucket);
  }
  return bucketById;
}

module.exports = {
  BUCKET_CODES,
  BUCKET_COLUMN,
  isRepeatCustomer,
  resolveBucketFromFlags,
  classifyCreditBucket,
  classifyCreditBucketForApplication,
  persistCreditBucket,
  classifyAndPersistCreditBucket,
  bulkClassifyAndPersist,
};
