const utilityService = require('../services/utilityService');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');

exports.getPincodeDetails = async (req, res) => {
  try {
    const { pincode } = req.params;
    const result = await utilityService.getPincodeDetails(pincode);
    return successResponse(res, 'Pincode details fetched', result);
  } catch (error) {
    if (error.statusCode) {
      return errorResponse(res, error.message, error.statusCode);
    }
    if (
      error.message.includes('Invalid') ||
      error.message.includes('not found') ||
      error.message.includes('manually') ||
      error.message.includes('timed out') ||
      error.message.includes('unavailable')
    ) {
      return errorResponse(res, error.message, 404);
    }
    return serverError(res, error);
  }
};

exports.validateIFSC = async (req, res) => {
  try {
    const { ifsc } = req.params;
    const result = await utilityService.validateIFSC(ifsc);
    return successResponse(res, 'IFSC details fetched', result);
  } catch (error) {
    if (error.message.includes('Invalid') || error.message.includes('Failed')) {
      return errorResponse(res, error.message, 400);
    }
    return serverError(res, error);
  }
};

exports.verifyEmail = async (req, res) => {
  try {
    const email = req.body?.email || req.query?.email;
    if (!email) {
      return errorResponse(res, 'Email address is required', 400);
    }
    const result = await utilityService.verifyEmail(email);
    return successResponse(res, 'Email verification completed', result);
  } catch (error) {
    return serverError(res, error);
  }
};

exports.healthCheck = async (req, res) => {
  try {
    const result = utilityService.getHealthStatus();
    return successResponse(res, 'Server is running', result);
  } catch (error) {
    return serverError(res, error);
  }
};

