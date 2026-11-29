'use strict';

/**
 * Extract last 3 monthly employer-matched salary credits from AA bank transactions.
 * Matches by company_name tokens in narration (NEFT/.../NOVONEST BIOTECH...), not "salary" keyword.
 */

const NOISE = new Set([
  'PRIVATE',
  'LIMITED',
  'LTD',
  'PVT',
  'INDIA',
  'SERVICES',
  'COMPANY',
  'CORP',
  'CORPORATION',
  'AND',
  'THE',
]);

const MIN_CREDIT = 5000;

function companyTokens(companyName) {
  return String(companyName || '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 4 && !NOISE.has(t));
}

function monthKey(dateStr) {
  return String(dateStr || '').slice(0, 7);
}

function narrationMatchesEmployer(narration, tokens) {
  if (!tokens.length) return false;
  const hay = String(narration || '').toUpperCase();
  return tokens.some((t) => hay.includes(t));
}

/**
 * @param {Array<{ date?: string, amount?: number, narration?: string }>} transactions
 * @param {string} companyName
 * @returns {{
 *   company_name: string,
 *   matched_token_count: number,
 *   credits: Array<{ date: string, amount: number, narration: string }>,
 *   appraised_salary: number|null,
 *   source: string
 * }|null}
 */
function extractEmployerSalaryCredits(transactions, companyName) {
  const name = String(companyName || '').trim();
  const tokens = companyTokens(name);
  if (!tokens.length) {
    return {
      company_name: name,
      matched_token_count: 0,
      credits: [],
      appraised_salary: null,
      source: 'employer_narration',
    };
  }

  const byMonth = new Map();
  for (const tx of Array.isArray(transactions) ? transactions : []) {
    const amount = Number(tx.amount);
    if (!Number.isFinite(amount) || amount < MIN_CREDIT) continue;
    const date = String(tx.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (!narrationMatchesEmployer(tx.narration, tokens)) continue;

    const mk = monthKey(date);
    const prev = byMonth.get(mk);
    if (!prev || amount > prev.amount) {
      byMonth.set(mk, {
        date,
        amount: Math.round(amount * 100) / 100,
        narration: String(tx.narration || '').trim(),
      });
    }
  }

  const credits = [...byMonth.keys()]
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 3)
    .map((mk) => byMonth.get(mk));

  const appraised_salary = credits.length
    ? Math.max(...credits.map((c) => c.amount))
    : null;

  return {
    company_name: name,
    matched_token_count: tokens.length,
    credits,
    appraised_salary,
    source: 'employer_narration',
  };
}

/**
 * Attach salary_cam_suggestion onto a normalized bank report object (mutates).
 */
function attachSalaryCamSuggestion(normalized, companyName) {
  if (!normalized || typeof normalized !== 'object') return normalized;
  const txns =
    (Array.isArray(normalized.ui?.recent_transactions) && normalized.ui.recent_transactions) ||
    (Array.isArray(normalized.ui?.salary_transactions) && normalized.ui.salary_transactions) ||
    [];
  normalized.salary_cam_suggestion = extractEmployerSalaryCredits(txns, companyName);
  return normalized;
}

module.exports = {
  companyTokens,
  extractEmployerSalaryCredits,
  attachSalaryCamSuggestion,
  MIN_CREDIT,
};
