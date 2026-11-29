/**
 * Secure, time-limited public video declaration upload links.
 */
const crypto = require('crypto');
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { APPLICATION_STATUS } = require('../../../../config/constants');
const { getDbTimestamp } = require('../../../../utils/common/helpers');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');
const s3Service = require('../../../../services/infra/s3Service');
const config = require('../../../../config/dotenvConfig');
const loanService = require('./loanService');

const TOKEN_TTL_HOURS = 48;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const ALLOWED_VIDEO_MIME = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
]);

function frontendBaseUrl() {
  const raw = process.env.FRONTEND_URL || 'http://localhost:5173';
  return String(raw).split(',')[0].trim().replace(/\/$/, '');
}

function maskName(fullName) {
  const name = String(fullName || '').trim();
  if (!name) return 'Customer';
  const parts = name.split(/\s+/);
  if (parts.length === 1) return `${parts[0].slice(0, 1)}***`;
  return `${parts[0]} ${parts[parts.length - 1].slice(0, 1)}.`;
}

function generateToken() {
  return crypto.randomBytes(24).toString('hex');
}

async function ensureTokenTable() {
  // Migration owns schema; this is a soft no-op check for early deploys.
  return true;
}

async function createVideoDeclarationLink(applicationId, adminId, { ttlHours = TOKEN_TTL_HOURS } = {}) {
  await ensureTokenTable();
  const app = await db.select(
    TABLES.LOAN_APPLICATIONS,
    'id, user_id, lead_id, loan_account_number, application_status, video_declaration_url',
    'id = ?',
    [applicationId]
  );
  if (!app) {
    const err = new Error('Application not found');
    err.statusCode = 404;
    throw err;
  }

  const allowed = [
    APPLICATION_STATUS.OFFER_SENT,
    APPLICATION_STATUS.OFFER_ACCEPTED,
    APPLICATION_STATUS.VIDEO_DECLARATION_PENDING,
    APPLICATION_STATUS.VIDEO_DECLARATION_REJECTED,
    APPLICATION_STATUS.VIDEO_DECLARATION_SUBMITTED,
  ];
  if (!allowed.includes(app.application_status)) {
    const err = new Error(
      `Cannot generate video link while application is ${String(app.application_status || '').replace(/_/g, ' ')}`
    );
    err.statusCode = 400;
    throw err;
  }

  // Revoke prior open tokens for this application
  await db.update(
    TABLES.VIDEO_DECLARATION_TOKENS,
    { status: 'revoked' },
    `loan_application_id = ? AND status = 'pending'`,
    [applicationId]
  ).catch(() => {});

  const token = generateToken();
  const expiresAt = new Date(Date.now() + Math.max(1, Number(ttlHours) || TOKEN_TTL_HOURS) * 3600 * 1000);
  const insert = await db.insert(TABLES.VIDEO_DECLARATION_TOKENS, {
    loan_application_id: applicationId,
    user_id: app.user_id,
    token,
    status: 'pending',
    expires_at: expiresAt,
    created_by_admin: adminId || null,
    created_at: getDbTimestamp(),
  });

  const uploadUrl = `${frontendBaseUrl()}/video-declaration/${token}`;
  return {
    id: insert.insertId,
    token,
    uploadUrl,
    expiresAt: expiresAt.toISOString(),
    applicationRef: publicLoanRef(app),
  };
}

async function loadTokenRow(token) {
  if (!token || String(token).length < 16) return null;
  return db.query(
    `SELECT t.*, la.lead_id, la.loan_account_number, la.application_status,
            la.approved_amount, la.principal_amount, la.total_repayment_amount, la.due_date,
            la.offer_accepted_at, la.offer_sent_at,
            up.full_name AS customer_full_name
     FROM ${TABLES.VIDEO_DECLARATION_TOKENS} t
     JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = t.loan_application_id
     LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = t.user_id
     WHERE t.token = ?
     LIMIT 1`,
    [String(token)]
  );
}

async function getPublicVideoLink(token) {
  const row = await loadTokenRow(token);
  if (!row) {
    const err = new Error('Invalid or expired video declaration link');
    err.statusCode = 404;
    err.code = 'INVALID_TOKEN';
    throw err;
  }

  const expired = new Date(row.expires_at).getTime() < Date.now() || row.status === 'expired';
  if (expired && row.status === 'pending') {
    await db.update(TABLES.VIDEO_DECLARATION_TOKENS, { status: 'expired' }, 'id = ?', [row.id]).catch(() => {});
  }
  if ((expired || row.status === 'expired' || row.status === 'revoked') && row.status !== 'used') {
    const err = new Error('This video declaration link has expired. Ask your loan manager for a new link.');
    err.statusCode = 410;
    err.code = 'LINK_EXPIRED';
    throw err;
  }

  return {
    token: row.token,
    status: row.status,
    isExpired: expired,
    alreadySubmitted: row.status === 'used' || Boolean(row.video_url),
    customerName: maskName(row.customer_full_name),
    applicationRef: publicLoanRef(row),
    loanAmount: Number(row.approved_amount || row.principal_amount || 0),
    repayAmount: Number(row.total_repayment_amount || 0),
    repayDate: row.due_date || null,
    sanctionDate: row.offer_accepted_at || row.offer_sent_at || null,
    expiresAt: row.expires_at,
    maxBytes: MAX_VIDEO_BYTES,
    allowedMimeTypes: [...ALLOWED_VIDEO_MIME],
  };
}

async function uploadPublicVideo(token, file) {
  const row = await loadTokenRow(token);
  if (!row) {
    const err = new Error('Invalid video declaration link');
    err.statusCode = 404;
    throw err;
  }
  if (row.status !== 'pending') {
    const err = new Error('This link has already been used or revoked');
    err.statusCode = 409;
    throw err;
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    const err = new Error('This video declaration link has expired');
    err.statusCode = 410;
    throw err;
  }
  if (!file?.buffer) {
    const err = new Error('No video file provided');
    err.statusCode = 400;
    throw err;
  }
  if (file.size > MAX_VIDEO_BYTES) {
    const err = new Error('Video must be 50 MB or smaller');
    err.statusCode = 400;
    throw err;
  }
  const mime = String(file.mimetype || '').toLowerCase();
  if (!ALLOWED_VIDEO_MIME.has(mime)) {
    const err = new Error('Only MP4, WebM, or MOV videos are allowed');
    err.statusCode = 400;
    throw err;
  }

  const uploadResult = await s3Service.uploadBuffer(file.buffer, {
    userId: row.user_id,
    category: 'video-declarations',
    originalName: file.originalname || 'declaration.webm',
    contentType: mime,
  });
  const videoUrl = uploadResult.url || uploadResult.key;
  if (!videoUrl) {
    const err = new Error('Video upload failed');
    err.statusCode = 500;
    throw err;
  }
  return { videoUrl, fileName: file.originalname, fileSize: file.size, contentType: mime };
}

async function submitPublicVideo(token, videoUrl) {
  const row = await loadTokenRow(token);
  if (!row) {
    const err = new Error('Invalid video declaration link');
    err.statusCode = 404;
    throw err;
  }
  if (row.status !== 'pending') {
    const err = new Error('This link has already been used or revoked');
    err.statusCode = 409;
    throw err;
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    const err = new Error('This video declaration link has expired');
    err.statusCode = 410;
    throw err;
  }
  if (!videoUrl || !String(videoUrl).trim()) {
    const err = new Error('Video URL is required');
    err.statusCode = 400;
    throw err;
  }

  const result = await loanService.uploadVideoDeclaration(
    row.user_id,
    row.loan_application_id,
    String(videoUrl).trim(),
    { staffAssist: true }
  );

  await db.update(
    TABLES.VIDEO_DECLARATION_TOKENS,
    {
      status: 'used',
      used_at: getDbTimestamp(),
      video_url: String(videoUrl).trim(),
    },
    'id = ? AND status = ?',
    [row.id, 'pending']
  );

  return {
    submitted: true,
    applicationRef: publicLoanRef(row),
    message: result?.message || 'Video declaration submitted successfully',
  };
}

module.exports = {
  createVideoDeclarationLink,
  getPublicVideoLink,
  uploadPublicVideo,
  submitPublicVideo,
  MAX_VIDEO_BYTES,
  ALLOWED_VIDEO_MIME,
};
