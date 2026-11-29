const { normalizeIndianMobile } = require('../../../utils/common/helpers');

/**
 * Collect every non-primary alternate/contact mobile for MIS export.
 * Includes profile alternate (supports comma-separated) + all reference mobiles.
 */
function collectAlternateNumbers({ primaryMobile, alternateMobile, referenceMobiles = [] } = {}) {
  const primary = normalizeIndianMobile(primaryMobile);
  const seen = new Set();
  const out = [];

  const push = (raw) => {
    if (raw == null || raw === '') return;
    String(raw)
      .split(/[,;/|]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((piece) => {
        const n = normalizeIndianMobile(piece);
        if (!n || n.length < 10) return;
        if (primary && n === primary) return;
        if (seen.has(n)) return;
        seen.add(n);
        out.push(n);
      });
  };

  push(alternateMobile);
  (Array.isArray(referenceMobiles) ? referenceMobiles : [referenceMobiles]).forEach(push);

  return out.join(', ');
}

/**
 * Final Status for pending collection MIS rows.
 */
function resolvePendingCollectionFinalStatus({ partPayCount = 0, maxDpd = 0 } = {}) {
  if (Number(partPayCount) > 0) return 'Part Payment';
  if (Number(maxDpd) > 0) return 'Unpaid';
  return 'Disbursed';
}

module.exports = {
  collectAlternateNumbers,
  resolvePendingCollectionFinalStatus,
};
