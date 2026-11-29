const documentRequestService = require('../services/documentRequestService');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');

/**
 * Controller for Customer Document Collection via WhatsApp / Web Link
 */

// 1. Credit Manager: Create document request & generate link
exports.createRequest = async (req, res) => {
  try {
    const applicationId = parseInt(req.params.applicationId, 10);
    if (!applicationId) {
      return errorResponse(res, 'Valid application ID is required', 400);
    }

    const {
      documentTypes = [],
      customDocuments = [],
      customerNotes = '',
      adminNotes = '',
      expiresInHours = 72,
    } = req.body;

    const data = await documentRequestService.createDocumentRequest({
      loanApplicationId: applicationId,
      requestedByAdminId: req.admin?.id || null,
      documentTypes,
      customDocuments,
      customerNotes,
      adminNotes,
      expiresInHours,
    });

    return successResponse(
      res,
      'Document request created successfully. Upload link generated.',
      data,
      201
    );
  } catch (err) {
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode);
    return serverError(res, err);
  }
};

// 2. Credit Manager: List document requests for an application
exports.listRequests = async (req, res) => {
  try {
    const applicationId = parseInt(req.params.applicationId, 10);
    if (!applicationId) {
      return errorResponse(res, 'Valid application ID is required', 400);
    }

    const data = await documentRequestService.listDocumentRequests(applicationId);
    return successResponse(res, 'Document requests retrieved', data);
  } catch (err) {
    return serverError(res, err);
  }
};

// 3. Credit Manager: Get supported document types master list
exports.getSupportedTypes = async (req, res) => {
  try {
    const data = documentRequestService.getSupportedDocumentTypes();
    return successResponse(res, 'Supported document types', data);
  } catch (err) {
    return serverError(res, err);
  }
};

// 4. Credit Manager: Review / Update request status
exports.updateRequestStatus = async (req, res) => {
  try {
    const requestId = parseInt(req.params.requestId, 10);
    if (!requestId) return errorResponse(res, 'Invalid request ID', 400);

    const { status, adminNotes } = req.body;
    const data = await documentRequestService.updateRequestStatus(
      requestId,
      req.admin?.id,
      { status, adminNotes }
    );
    return successResponse(res, 'Request status updated', data);
  } catch (err) {
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode);
    return serverError(res, err);
  }
};

// 5. Credit Manager: Review / Update specific item status (approve / reject)
exports.updateItemStatus = async (req, res) => {
  try {
    const requestId = parseInt(req.params.requestId, 10);
    const itemId = parseInt(req.params.itemId, 10);
    if (!requestId || !itemId) {
      return errorResponse(res, 'Invalid request or item ID', 400);
    }

    const { status, rejectionReason } = req.body;
    const data = await documentRequestService.updateItemStatus(
      requestId,
      itemId,
      req.admin?.id,
      { status, rejectionReason }
    );
    return successResponse(res, 'Item status updated', data);
  } catch (err) {
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode);
    return serverError(res, err);
  }
};

// ==========================================
// PUBLIC CUSTOMER CONTROLLERS (Token-based)
// ==========================================

// 6. Public Customer: View document request by token
exports.getPublicRequest = async (req, res) => {
  try {
    const { token } = req.params;
    if (!token) return errorResponse(res, 'Request token required', 400);

    const data = await documentRequestService.getPublicRequestByToken(token);
    return successResponse(res, 'Document request details', data);
  } catch (err) {
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode, err.code);
    return serverError(res, err);
  }
};

// 7. Public Customer: Upload file for an item
exports.uploadPublicDocument = async (req, res) => {
  try {
    const { token } = req.params;
    const itemId = parseInt(req.body.itemId, 10);

    if (!token || !itemId) {
      return errorResponse(res, 'Token and Item ID are required', 400);
    }

    if (!req.file) {
      return errorResponse(res, 'No file uploaded', 400);
    }

    const data = await documentRequestService.uploadPublicDocument(token, itemId, req.file);
    return successResponse(res, 'Document uploaded successfully', data);
  } catch (err) {
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode);
    return serverError(res, err);
  }
};

// 8. Public Customer: Final submit
exports.submitPublicDocuments = async (req, res) => {
  try {
    const { token } = req.params;
    if (!token) return errorResponse(res, 'Token is required', 400);

    const { customerNotes } = req.body;
    const data = await documentRequestService.submitCustomerDocuments(token, { customerNotes });
    return successResponse(res, 'Documents submitted successfully', data);
  } catch (err) {
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode);
    return serverError(res, err);
  }
};
