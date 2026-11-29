const { indiaCivilDate } = require('../../../utils/date/indiaCalendar');
const { crifFeatures } = require('./crifFeatures');
const { aaSalaryFeatures } = require('./aaSalaryFeatures');
const { aaBehaviourFeatures } = require('./aaBehaviourFeatures');
const { crossCheckFeatures } = require('./crossCheckFeatures');
const { historyFeatures } = require('./historyFeatures');

const FEATURE_SCHEMA_VERSION = 'payday-v1';

function isBlank(value) {
  return value == null || value === '' || (typeof value === 'number' && !Number.isFinite(value));
}

function assign(target, availability, key, value) {
  if (isBlank(value)) {
    target[key] = null;
    availability[key] = 'unavailable';
    return;
  }
  target[key] = typeof value === 'number' ? Math.round(value * 10000) / 10000 : value;
  availability[key] = 'mapped';
}

/**
 * @param {object} collected output of dataCollector. Names are used only to score a match.
 * @returns {{ version: string, values: object, availability: object, as_of: string }}
 */
function buildFeatures(collected) {
  const asOf = collected.asOf instanceof Date ? collected.asOf : new Date(collected.asOf || Date.now());
  const values = {};
  const availability = {};

  const crif = crifFeatures({
    available: collected.crif?.available,
    failed: collected.crif?.failed,
    mapped: collected.crif?.mapped || null,
    ageDays: collected.crif?.ageDays,
    asOf,
  });
  const salary = aaSalaryFeatures({
    available: collected.aa?.available,
    salaryTransactions: collected.aa?.salaryTransactions || [],
    companyName: collected.companyName || null,
    asOf,
  });
  const behaviour = aaBehaviourFeatures({
    available: collected.aa?.available,
    failed: collected.aa?.failed,
    ageDays: collected.aa?.ageDays,
    transactions: collected.aa?.transactions || [],
    monthly: collected.aa?.monthly || [],
    salaryTransactions: collected.aa?.salaryTransactions || [],
    asOf,
  });
  const history = historyFeatures({
    completedLoans: collected.completedLoans,
    repayments: collected.repayments || [],
    asOf,
  });
  const cross = crossCheckFeatures({
    crifObligation: crif.total_obligation_emi,
    aaObligation: behaviour.aa_monthly_loan_debits,
    crifAvailable: Boolean(collected.crif?.available),
    aaAvailable: Boolean(collected.aa?.available),
    profileName: collected.profileName || null,
    bureauName: collected.bureauName || null,
    bankName: collected.bankName || null,
    storedScores: collected.storedScores || [],
  });

  const application = {
    age: collected.age,
    requested_amount: collected.requestedAmount,
    employment_type: collected.employmentType || null,
    disbursal_date: collected.disbursalDate || indiaCivilDate(asOf),
    pincode_serviceable: collected.serviceable,
    fraud_hit: collected.fraudHit,
    duplicate_hit: collected.duplicateHit,
    checks_degraded: collected.checksDegraded ? 1 : 0,
  };

  for (const partial of [crif, salary, behaviour, history, cross, application]) {
    for (const [key, value] of Object.entries(partial)) {
      assign(values, availability, key, value);
    }
  }

  if (!collected.crif?.available) {
    values.bureau_available = 0;
    values.bureau_failed = 1;
    availability.bureau_available = 'mapped';
    availability.bureau_failed = 'mapped';
  }
  if (!collected.aa?.available) {
    values.aa_available = 0;
    values.aa_failed = 1;
    availability.aa_available = 'mapped';
    availability.aa_failed = 'mapped';
  }

  return {
    version: FEATURE_SCHEMA_VERSION,
    values,
    availability,
    as_of: asOf.toISOString(),
  };
}

module.exports = { buildFeatures, FEATURE_SCHEMA_VERSION };
