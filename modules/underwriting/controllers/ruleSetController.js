const ruleSetService = require('../services/ruleSetService');
const simulationService = require('../services/simulationService');
const { successResponse, errorResponse, serverError } = require('../../../utils/common/helpers');

function fail(res, error) {
  if (error.statusCode) return errorResponse(res, error.message, error.statusCode, error.errors || null);
  return serverError(res, error);
}

function admin(req) {
  return { id: req.user?.id, role: req.user?.role, role_code: req.user?.role_code };
}

async function list(req, res) {
  try {
    const rows = await ruleSetService.listRuleSets({
      productCode: req.query.product_code,
      status: req.query.status,
    });
    return successResponse(res, 'Rule sets fetched', rows);
  } catch (error) {
    return fail(res, error);
  }
}

async function create(req, res) {
  try {
    const row = await ruleSetService.createRuleSet(req.body, req.user?.id);
    return successResponse(res, 'Draft rule set created', row);
  } catch (error) {
    return fail(res, error);
  }
}

async function getOne(req, res) {
  try {
    return successResponse(res, 'Rule set fetched', await ruleSetService.getRuleSet(req.params.id));
  } catch (error) {
    return fail(res, error);
  }
}

async function update(req, res) {
  try {
    return successResponse(res, 'Rule set updated', await ruleSetService.updateRuleSet(req.params.id, req.body));
  } catch (error) {
    return fail(res, error);
  }
}

async function remove(req, res) {
  try {
    await ruleSetService.removeRuleSet(req.params.id);
    return successResponse(res, 'Draft rule set deleted', null);
  } catch (error) {
    return fail(res, error);
  }
}

async function addRule(req, res) {
  try {
    return successResponse(res, 'Rule added', await ruleSetService.addRule(req.params.id, req.body));
  } catch (error) {
    return fail(res, error);
  }
}

async function updateRule(req, res) {
  try {
    return successResponse(
      res,
      'Rule updated',
      await ruleSetService.updateRule(req.params.id, req.params.ruleId, req.body)
    );
  } catch (error) {
    return fail(res, error);
  }
}

async function removeRule(req, res) {
  try {
    await ruleSetService.removeRule(req.params.id, req.params.ruleId);
    return successResponse(res, 'Rule deleted', null);
  } catch (error) {
    return fail(res, error);
  }
}

async function replacePolicy(req, res) {
  try {
    const rows = await ruleSetService.replacePolicy(req.params.id, req.body.rows);
    return successResponse(res, 'Policy matrix saved', rows);
  } catch (error) {
    return fail(res, error);
  }
}

async function replaceLadder(req, res) {
  try {
    const rows = await ruleSetService.replaceLadder(req.params.id, req.body.rows);
    return successResponse(res, 'Limit ladder saved', rows);
  } catch (error) {
    return fail(res, error);
  }
}

async function clone(req, res) {
  try {
    return successResponse(res, 'Rule set cloned', await ruleSetService.cloneRuleSet(req.params.id, req.user?.id));
  } catch (error) {
    return fail(res, error);
  }
}

async function promote(req, res) {
  try {
    const row = await ruleSetService.promote(req.params.id, req.body.to, admin(req), req.ip);
    return successResponse(res, 'Rule set promoted', row);
  } catch (error) {
    return fail(res, error);
  }
}

async function simulate(req, res) {
  try {
    return successResponse(res, 'Simulation completed', await simulationService.simulate(req.params.id));
  } catch (error) {
    return fail(res, error);
  }
}

module.exports = {
  list,
  create,
  getOne,
  update,
  remove,
  addRule,
  updateRule,
  removeRule,
  replacePolicy,
  replaceLadder,
  clone,
  promote,
  simulate,
};
