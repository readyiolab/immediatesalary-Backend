const blockedIdentifierService = require('../../../services/audit/blockedIdentifierService');
const { successResponse, createdResponse, errorResponse, serverError } = require('../../../utils/common/helpers');

exports.listBlockedIdentifiers = async (req, res) => {
  try {
    const items = await blockedIdentifierService.listBlockedIdentifiers({
      type: req.query.type || null,
      activeOnly: String(req.query.activeOnly || '1') !== '0',
      limit: req.query.limit,
      offset: req.query.offset,
    });
    return successResponse(res, 'Blocked identifiers', { items });
  } catch (error) {
    return serverError(res, error);
  }
};

exports.addBlockedIdentifier = async (req, res) => {
  try {
    const adminId = req.user?.id || req.user?.userId || req.admin?.id;
    const result = await blockedIdentifierService.addBlockedIdentifier(
      {
        identifierType: req.body.identifier_type || req.body.identifierType,
        identifierValue: req.body.identifier_value || req.body.identifierValue,
        reason: req.body.reason,
        expiresAt: req.body.expires_at || req.body.expiresAt || null,
      },
      adminId
    );
    return createdResponse(res, 'Identifier blocked', result);
  } catch (error) {
    if (
      /required|must be one of/i.test(error.message || '')
    ) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.removeBlockedIdentifier = async (req, res) => {
  try {
    const adminId = req.user?.id || req.user?.userId || req.admin?.id;
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'id required', 400);
    const result = await blockedIdentifierService.deactivateBlockedIdentifier(id, adminId);
    return successResponse(res, 'Blocked identifier deactivated', result);
  } catch (error) {
    if (/not found/i.test(error.message || '')) return errorResponse(res, error.message, 404);
    return serverError(res, error);
  }
};
