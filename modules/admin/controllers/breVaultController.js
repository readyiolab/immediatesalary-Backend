const brePolicyVaultService = require('../../../services/finance/brePolicyVaultService');
const { successResponse, errorResponse } = require('../../../utils/common/helpers');

exports.getVaultStatus = (req, res) => {
  const required = brePolicyVaultService.isVaultEnabled();
  if (!required) {
    return successResponse(res, 'Vault not configured', { required: false, unlocked: true });
  }

  const token = brePolicyVaultService.extractTokenFromRequest(req);
  const adminId = req.user?.id;
  const result = brePolicyVaultService.verifyVaultToken(token, adminId);

  return successResponse(res, 'Vault status', {
    required: true,
    unlocked: result.valid,
  });
};

exports.unlockVault = (req, res) => {
  if (!brePolicyVaultService.isVaultEnabled()) {
    return successResponse(res, 'Vault not configured', {
      required: false,
      unlocked: true,
      vault_token: null,
    });
  }

  const { password } = req.body || {};
  if (!brePolicyVaultService.verifyPassword(password)) {
    return errorResponse(res, 'Incorrect vault password', 401);
  }

  const adminId = req.user?.id;
  const vaultToken = brePolicyVaultService.issueVaultToken(adminId);

  return successResponse(res, 'Vault unlocked', {
    required: true,
    unlocked: true,
    vault_token: vaultToken,
    expires_in: process.env.BRE_POLICY_VAULT_TOKEN_TTL || '8h',
  });
};
