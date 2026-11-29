/**
 * Compatibility shim — loan product catalog is retired.
 * Prefer config/loanTermsDefaults.js. Methods keep old names for residual call sites/tests.
 */
const terms = require('../../../../config/loanTermsDefaults');

class ProductService {
  async getAllProducts() {
    return [terms.asLegacyProductShape()];
  }

  async getProductById() {
    return terms.asLegacyProductShape();
  }

  async getProductByCode() {
    return terms.asLegacyProductShape();
  }

  async getDefaultProduct() {
    return terms.asLegacyProductShape();
  }

  async createProduct() {
    throw terms.catalogRetiredError('create products');
  }

  async updateProduct() {
    throw terms.catalogRetiredError('update products');
  }

  async deactivateSatelliteFees() {
    return { skipped: true };
  }

  async activateProduct() {
    throw terms.catalogRetiredError('activate products');
  }

  async deactivateProduct() {
    throw terms.catalogRetiredError('deactivate products');
  }

  async setDefaultProduct() {
    throw terms.catalogRetiredError('set default product');
  }

  async deleteProduct() {
    throw terms.catalogRetiredError('delete products');
  }

  async validateAndNormalizeFees(_productId, feeBreakdown = null, _preloaded = null) {
    return terms.validateAndNormalizeFees(feeBreakdown);
  }

  calculateLoanDetails(principal, tenureDays, interestRateDaily, feeBreakdown = {}) {
    return terms.calculateLoanDetails(principal, tenureDays, interestRateDaily, feeBreakdown);
  }

  async getDefaultFees() {
    return terms.getDefaultFees();
  }

  async validateLoanParams(_productId, amount, tenureDays, interestRateDaily) {
    return terms.validateLoanParams(amount, tenureDays, interestRateDaily);
  }
}

module.exports = new ProductService();
