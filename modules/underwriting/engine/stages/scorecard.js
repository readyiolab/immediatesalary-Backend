const { runStage } = require('./knockout');

function bandForScore(score, cutoffs) {
  const order = ['A', 'B', 'C', 'D'];
  for (const band of order) {
    const cutoff = Number(cutoffs?.[band]);
    if (Number.isFinite(cutoff) && score >= cutoff) return band;
  }
  return 'E';
}

function cutoffsValid(cutoffs) {
  if (!cutoffs) return false;
  const values = ['A', 'B', 'C', 'D'].map((band) => Number(cutoffs[band]));
  if (values.some((n) => !Number.isFinite(n))) return false;
  return values[0] > values[1] && values[1] > values[2] && values[2] > values[3];
}

function runScorecard(rules, features, availability, cutoffs) {
  const { evaluated, hits } = runStage(rules, features, availability);
  const score = hits.reduce((sum, rule) => sum + Number(rule.points || 0), 0);
  const band = cutoffsValid(cutoffs) ? bandForScore(score, cutoffs) : null;
  return { score, band, evaluated, cutoffsValid: cutoffsValid(cutoffs) };
}

module.exports = { runScorecard, bandForScore, cutoffsValid };
