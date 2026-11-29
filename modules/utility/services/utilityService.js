const { getPincodeDetails, validateIFSC } = require('../../../services/bank/externalApiService');
const quickEmailVerificationService = require('../../../services/verification/quickEmailVerificationService');

class UtilityService {
  async getPincodeDetails(pincode) {
    if (!/^[1-9][0-9]{5}$/.test(pincode)) {
      throw new Error('Invalid pincode format');
    }

    const result = await getPincodeDetails(pincode);

    if (result.success) {
      return result.data;
    }

    const err = new Error(result.message || 'Pincode details not found. Please enter city and state manually.');
    err.statusCode = result.isCircuitOpen ? 503 : 404;
    throw err;
  }

  async validateIFSC(ifsc) {
    const code = String(ifsc || '').replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(code)) {
      throw new Error('Invalid IFSC format');
    }

    const result = await validateIFSC(code);

    if (result.success) {
      return result.data;
    } else {
      throw new Error(result.message || 'Failed to validate IFSC code');
    }
  }

  async verifyEmail(email) {
    return await quickEmailVerificationService.verifyEmail(email);
  }

  getHealthStatus() {
    return {
      status: 'running',
      timestamp: new Date().toISOString()
    };
  }
}

module.exports = new UtilityService();
