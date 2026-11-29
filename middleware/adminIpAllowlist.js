/**
 * Item 8 defense-in-depth: when ADMIN_IP_ALLOWLIST is set, only those CIDRs/IPs
 * may hit /api/v1/admin*. Empty / unset = disabled (ZTNA/nginx still recommended).
 */
const { getClientIpAddress } = require('../utils/common/helpers');

function parseAllowlist(raw) {
  return String(raw || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function ipv4ToInt(ip) {
  const parts = String(ip).replace(/^::ffff:/i, '').split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const octet = Number(p);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    n = (n << 8) + octet;
  }
  return n >>> 0;
}

function matchCidr(ip, rule) {
  const normalizedIp = String(ip || '').replace(/^::ffff:/i, '');
  if (rule.includes('/')) {
    const [base, bitsStr] = rule.split('/');
    const bits = Number(bitsStr);
    const ipInt = ipv4ToInt(normalizedIp);
    const baseInt = ipv4ToInt(base);
    if (ipInt == null || baseInt == null || !Number.isInteger(bits) || bits < 0 || bits > 32) {
      return false;
    }
    if (bits === 0) return true;
    const mask = bits === 32 ? 0xffffffff : (~((1 << (32 - bits)) - 1)) >>> 0;
    return (ipInt & mask) === (baseInt & mask);
  }
  return normalizedIp === rule.replace(/^::ffff:/i, '');
}

function isIpAllowed(ip, allowlist) {
  if (!allowlist.length) return true;
  if (!ip || ip === 'Unknown') return false;
  return allowlist.some((rule) => matchCidr(ip, rule));
}

function adminIpAllowlistMiddleware(req, res, next) {
  const allowlist = parseAllowlist(process.env.ADMIN_IP_ALLOWLIST);
  if (!allowlist.length) return next();

  const ip = getClientIpAddress(req);
  if (isIpAllowed(ip, allowlist)) return next();

  console.warn(`[AdminIpAllowlist] Denied ${req.method} ${req.originalUrl} from ${ip}`);
  return res.status(403).json({
    status: 0,
    message: 'Admin access is restricted to approved networks',
    code: 'ADMIN_IP_DENIED',
  });
}

module.exports = {
  adminIpAllowlistMiddleware,
  parseAllowlist,
  isIpAllowed,
  matchCidr,
};
