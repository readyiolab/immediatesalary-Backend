const jsonLogic = require('json-logic-js');

const ALLOWED = new Set([
  '==', '===', '!=', '!==', '>', '>=', '<', '<=',
  'and', 'or', '!', '!!', 'var', 'if', 'in',
  'missing', 'missing_some',
  '+', '-', '*', '/', '%', 'min', 'max',
]);

function assertSafe(logic, path = '$') {
  if (logic == null || typeof logic !== 'object') return;
  if (Array.isArray(logic)) {
    logic.forEach((item, index) => assertSafe(item, `${path}[${index}]`));
    return;
  }
  const keys = Object.keys(logic);
  if (keys.length !== 1) {
    throw Object.assign(new Error(`Rule logic at ${path} must contain one operator`), { statusCode: 400 });
  }
  const op = keys[0];
  if (!ALLOWED.has(op)) {
    throw Object.assign(new Error(`Operator not allowed: ${op}`), { statusCode: 400 });
  }
  assertSafe(logic[op], `${path}.${op}`);
}

function referencedVars(logic, acc = new Set()) {
  if (logic == null || typeof logic !== 'object') return acc;
  if (Array.isArray(logic)) {
    logic.forEach((item) => referencedVars(item, acc));
    return acc;
  }
  const op = Object.keys(logic)[0];
  if (op === 'var') {
    const raw = logic.var;
    const name = Array.isArray(raw) ? raw[0] : raw;
    if (typeof name === 'string' && name) acc.add(name.split('.')[0]);
  } else if (op) {
    referencedVars(logic[op], acc);
  }
  return acc;
}

function evaluate(logic, data) {
  assertSafe(logic);
  return jsonLogic.apply(logic, data);
}

module.exports = { assertSafe, referencedVars, evaluate, ALLOWED };
