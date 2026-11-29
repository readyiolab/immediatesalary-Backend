function tokens(value) {
  return new Set(
    String(value || '')
      .toUpperCase()
      .replace(/[^A-Z ]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !['MR', 'MRS', 'MS', 'SHRI', 'SMT'].includes(t))
  );
}

function overlapScore(left, right) {
  const a = tokens(left);
  const b = tokens(right);
  if (!a.size || !b.size) return null;
  let hit = 0;
  for (const token of a) {
    if (b.has(token)) hit += 1;
  }
  return Math.round((hit / a.size) * 100);
}

function crossCheckFeatures({
  crifObligation,
  aaObligation,
  crifAvailable,
  aaAvailable,
  profileName,
  bureauName,
  bankName,
  storedScores = [],
}) {
  let mismatch = null;
  if (crifAvailable && aaAvailable && crifObligation != null && aaObligation != null) {
    const denom = Math.max(Number(crifObligation), Number(aaObligation), 1);
    mismatch = Math.round((Math.abs(Number(crifObligation) - Number(aaObligation)) / denom) * 10000) / 10000;
  }

  const pairwise = [
    overlapScore(profileName, bureauName),
    overlapScore(profileName, bankName),
    overlapScore(bureauName, bankName),
  ].filter((n) => n != null);
  const stored = storedScores.map(Number).filter((n) => Number.isFinite(n));
  const parts = [...pairwise, ...stored];
  const nameMatch = parts.length
    ? Math.round(parts.reduce((s, n) => s + n, 0) / parts.length)
    : null;

  return {
    crif_vs_aa_obligation_mismatch: mismatch,
    name_match_score: nameMatch,
  };
}

module.exports = { crossCheckFeatures, overlapScore };
