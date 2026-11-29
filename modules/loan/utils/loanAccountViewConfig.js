/**
 * Resolve loan-account view UI config from product.ui_config.
 * Null / missing config → safe defaults (all sections on) so live products are unchanged.
 */

const DEFAULT_LOAN_ACCOUNT_VIEW = Object.freeze({
  enabled: true,
  sections: Object.freeze([
    'summary',
    'disbursementDetails',
    'interestBreakdown',
    'statementOfAccount',
  ]),
  fields: Object.freeze({
    showPenalty: true,
    showBounceCharge: true,
    showActualDaysUsed: true,
  }),
});

function parseUiConfig(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * @param {object|null} product - product row or { ui_config }
 * @returns {{ enabled: boolean, sections: string[], fields: object }}
 */
function resolveLoanAccountViewConfig(product) {
  const parsed = parseUiConfig(product?.ui_config ?? product?.product_ui_config);
  const lav = parsed?.loanAccountView || {};

  const sections = Array.isArray(lav.sections) && lav.sections.length
    ? lav.sections.filter((s) => typeof s === 'string')
    : [...DEFAULT_LOAN_ACCOUNT_VIEW.sections];

  return {
    enabled: lav.enabled !== false,
    sections,
    fields: {
      ...DEFAULT_LOAN_ACCOUNT_VIEW.fields,
      ...(lav.fields && typeof lav.fields === 'object' ? lav.fields : {}),
    },
  };
}

module.exports = {
  DEFAULT_LOAN_ACCOUNT_VIEW,
  resolveLoanAccountViewConfig,
  parseUiConfig,
};
