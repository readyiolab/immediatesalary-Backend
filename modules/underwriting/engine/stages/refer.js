const { runStage } = require('./knockout');

function runRefer(rules, features, availability) {
  const { evaluated, hits } = runStage(rules, features, availability);
  return { refer: hits.length > 0, hits, evaluated };
}

module.exports = { runRefer };
