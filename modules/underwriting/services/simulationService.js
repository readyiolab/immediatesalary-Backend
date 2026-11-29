const config = require('../../../config/dotenvConfig');
const { run } = require('../engine');
const ruleSetRepository = require('../repositories/ruleSetRepository');
const policyRepository = require('../repositories/policyRepository');
const decisionRepository = require('../repositories/decisionRepository');
const { httpError } = require('./errors');

function isApproved(outcome) {
  return outcome === 'APPROVE' || outcome === 'APPROVE_REDUCED';
}

function distribution(rows, pick) {
  const bands = { A: 0, B: 0, C: 0, D: 0, E: 0 };
  for (const row of rows) {
    const band = pick(row);
    if (bands[band] != null) bands[band] += 1;
  }
  return bands;
}

function average(values) {
  if (!values.length) return 0;
  const sum = values.reduce((total, value) => total + value, 0);
  return Math.round((sum / values.length) * 100) / 100;
}

function rate(rows, pick) {
  if (!rows.length) return 0;
  const approved = rows.filter((row) => isApproved(pick(row))).length;
  return Math.round((approved / rows.length) * 10000) / 10000;
}

async function simulate(ruleSetId) {
  const ruleSet = await ruleSetRepository.findById(ruleSetId);
  if (!ruleSet) throw httpError(404, 'Rule set not found');
  if (ruleSet.status === 'RETIRED') throw httpError(409, 'Retired rule sets cannot be simulated');

  const limit = config.uwSimulationMaxApps || 200;
  const history = await decisionRepository.listRecentActive(limit);
  const usable = history.filter((row) => row.features && row.features.values && row.features.availability);
  const rules = await ruleSetRepository.listRules(ruleSet.id);
  const policyRows = await policyRepository.listPolicy(ruleSet.id);
  const ladderRows = await policyRepository.listLadder(ruleSet.id);

  const candidate = usable.map((row) => run({
    features: row.features.values,
    availability: row.features.availability,
    rules,
    bandCutoffs: ruleSet.band_cutoffs,
    policyRows,
    ladderRows,
  }));

  const baselineLimits = usable
    .map((row) => row.sanction_limit)
    .filter((value) => value != null && Number.isFinite(Number(value)))
    .map(Number);
  const candidateLimits = candidate
    .map((row) => (row.sanction_limit == null ? null : Number(row.sanction_limit)))
    .filter((value) => value != null && Number.isFinite(value));

  const baselineBands = distribution(usable, (row) => row.band);
  const candidateBands = distribution(candidate, (row) => row.band);
  const bandDelta = {};
  for (const band of Object.keys(baselineBands)) {
    bandDelta[band] = candidateBands[band] - baselineBands[band];
  }
  const baselineRate = rate(usable, (row) => row.outcome);
  const candidateRate = rate(candidate, (row) => row.outcome);
  const baselineAvg = average(baselineLimits);
  const candidateAvg = average(candidateLimits);

  return {
    rule_set_id: ruleSet.id,
    rule_set_version: ruleSet.version,
    sample_size: usable.length,
    baseline: {
      approval_rate: baselineRate,
      avg_limit: baselineAvg,
      bands: baselineBands,
    },
    candidate: {
      approval_rate: candidateRate,
      avg_limit: candidateAvg,
      bands: candidateBands,
    },
    delta: {
      approval_rate: Math.round((candidateRate - baselineRate) * 10000) / 10000,
      avg_limit: Math.round((candidateAvg - baselineAvg) * 100) / 100,
      bands: bandDelta,
    },
  };
}

module.exports = { simulate };
