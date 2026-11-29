const { evaluate, referencedVars } = require('../ruleEvaluator');

function sorted(rules) {
  return [...rules].sort((a, b) => Number(a.priority || 100) - Number(b.priority || 100));
}

function runStage(rules, features, availability) {
  const evaluated = [];
  const hits = [];
  for (const rule of sorted(rules)) {
    const missing = [...referencedVars(rule.logic_json)].filter(
      (name) => availability[name] !== 'mapped'
    );
    if (missing.length) {
      evaluated.push({ code: rule.code, skipped: true, missing });
      continue;
    }
    let hit = false;
    try {
      hit = Boolean(evaluate(rule.logic_json, features));
    } catch (error) {
      evaluated.push({ code: rule.code, error: error.message });
      continue;
    }
    evaluated.push({
      code: rule.code,
      hit,
      reason_code: hit ? rule.reason_code || null : null,
      points: hit ? Number(rule.points || 0) : 0,
    });
    if (hit) hits.push(rule);
  }
  return { evaluated, hits };
}

function runKnockout(rules, features, availability) {
  const { evaluated, hits } = runStage(rules, features, availability);
  return { decline: hits.length > 0, hits, evaluated };
}

module.exports = { runStage, runKnockout };
