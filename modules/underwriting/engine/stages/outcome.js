function pushReason(list, code, stage, priority) {
  if (!code) return;
  if (list.some((row) => row.code === code)) return;
  list.push({ code, stage, priority });
}

/**
 * Knockout wins. Bureau/AA failure or stale data refers, and does not decline
 * for band E or thin capacity. Band D and refer-rule hits refer when data is usable.
 */
function decideOutcome({
  knockoutHits,
  referHits,
  band,
  limitPaise,
  minTicketPaise,
  requestedPaise,
  bureauFailed,
  aaFailed,
  bureauStale,
  aaStale,
  profileIncomplete,
  policyMissing,
}) {
  const reasons = [];
  for (const rule of knockoutHits) {
    pushReason(reasons, rule.reason_code, 'knockout', Number(rule.priority || 10));
  }
  if (knockoutHits.length) {
    return { outcome: 'DECLINE', reasons };
  }

  if (bureauFailed) pushReason(reasons, 'R_BUREAU_UNAVAILABLE', 'refer', 20);
  if (bureauStale) pushReason(reasons, 'R_BUREAU_STALE', 'refer', 21);
  if (aaFailed) pushReason(reasons, 'R_AA_UNAVAILABLE', 'refer', 22);
  if (aaStale) pushReason(reasons, 'R_AA_STALE', 'refer', 23);
  if (profileIncomplete) pushReason(reasons, 'R_PROFILE_INCOMPLETE', 'refer', 24);
  if (policyMissing) pushReason(reasons, 'R_POLICY_MISSING', 'refer', 25);

  const dataGap = bureauFailed || aaFailed || bureauStale || aaStale || profileIncomplete || policyMissing;
  if (dataGap) {
    return { outcome: 'REFER', reasons };
  }

  if (band === 'E') {
    pushReason(reasons, 'R_BAND_E', 'score', 30);
    return { outcome: 'DECLINE', reasons };
  }

  if (limitPaise == null || minTicketPaise == null || limitPaise < minTicketPaise) {
    pushReason(reasons, 'R_INSUFFICIENT_CAPACITY', 'capacity', 40);
    return { outcome: 'DECLINE', reasons };
  }

  for (const rule of referHits) {
    pushReason(reasons, rule.reason_code, 'refer', Number(rule.priority || 50));
  }
  if (referHits.length || band === 'D') {
    if (band === 'D') pushReason(reasons, 'R_BAND_D', 'score', 60);
    return { outcome: 'REFER', reasons };
  }

  if (requestedPaise == null) {
    pushReason(reasons, 'R_PROFILE_INCOMPLETE', 'refer', 24);
    return { outcome: 'REFER', reasons };
  }
  if (requestedPaise <= limitPaise) {
    return { outcome: 'APPROVE', reasons };
  }
  return { outcome: 'APPROVE_REDUCED', reasons };
}

module.exports = { decideOutcome };
