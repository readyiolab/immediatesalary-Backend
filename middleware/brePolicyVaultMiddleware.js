const brePolicyVaultService = require('../services/finance/brePolicyVaultService');

function requireBrePolicyVault(req, res, next) {
  if (!brePolicyVaultService.isVaultEnabled()) {
    return next();
  }

  const token = brePolicyVaultService.extractTokenFromRequest(req);
  const adminId = req.user?.id || req.admin?.id;
  const result = brePolicyVaultService.verifyVaultToken(token, adminId);

  if (result.valid) {
    req.brePolicyVaultUnlocked = true;
    return next();
  }

  return res.status(403).json({
    status: 0,
    success: false,
    code: 'BRE_VAULT_REQUIRED',
    message: 'BRE / credit policy vault password required',
  });
}

module.exports = { requireBrePolicyVault };
