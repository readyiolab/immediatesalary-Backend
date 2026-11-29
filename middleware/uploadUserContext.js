const db = require('../config/database');
const TABLES = require('../config/tables');

/**
 * Resolve the customer user id for S3 path scoping (per-customer folders).
 */
async function resolveUploadUserId(req) {
  if (req.uploadUserId) {
    return req.uploadUserId;
  }

  const targetUserId = req.body?.targetUserId || req.query?.targetUserId;
  if (targetUserId) {
    return parseInt(targetUserId, 10);
  }

  const applicationId =
    req.params?.applicationId ||
    req.query?.applicationId ||
    req.body?.loanApplicationId ||
    req.body?.applicationId;

  if (applicationId) {
    let appId = applicationId;
    try {
      const { resolveApplicationRef } = require('../utils/loan/resolveApplicationRef');
      appId = await resolveApplicationRef(String(applicationId).trim());
    } catch {
      appId = applicationId;
    }
    const app = await db.select(TABLES.LOAN_APPLICATIONS, 'user_id', 'id = ?', [appId]);
    if (app?.user_id) {
      return app.user_id;
    }
  }

  const magicToken = req.body?.token || req.query?.token;
  if (magicToken) {
    const selfie = await db.select(
      TABLES.SELFIE_UPLOADS,
      'user_id',
      'magic_token = ? AND magic_token_expires_at > NOW() ORDER BY id DESC LIMIT 1',
      [magicToken]
    );
    if (selfie?.user_id) {
      return selfie.user_id;
    }
  }

  const fromAuth = req.user?.userId || req.user?.id;
  if (fromAuth) {
    return fromAuth;
  }

  return null;
}

/**
 * Attach req.uploadUserId before multer/S3 upload handlers.
 */
async function attachUploadUserId(req, res, next) {
  try {
    // F7: customers cannot redirect uploads via targetUserId (staff-assist only)
    const rawTarget = req.body?.targetUserId || req.query?.targetUserId;
    if (rawTarget && !req.user?.isAdmin && !req.admin) {
      return res.status(403).json({
        status: 0,
        message: 'targetUserId is only allowed for staff assisted uploads',
      });
    }

    const userId = await resolveUploadUserId(req);
    if (!userId) {
      return res.status(400).json({
        status: 0,
        message: 'Could not determine customer for file upload',
      });
    }
    req.uploadUserId = userId;
    next();
  } catch (error) {
    next(error);
  }
}

module.exports = {
  resolveUploadUserId,
  attachUploadUserId,
};
