/**
 * Seed BRE rules for credit / re-loan policy
 * Run: node scripts/seed_credit_policy_bre_rules.js
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const db = require('../config/database');

const RULES = [
  {
    category_id: 6,
    rule_code: 'RELOAN_ELIGIBLE',
    rule_name: 'Re-loan credit policy pass',
    field_name: 'reloan_eligible_flag',
    operator: '=',
    value_type: 'string',
    expected_value: 'Yes',
    is_mandatory: 1,
    failure_action: 'reject',
    failure_message: 'Customer blocked by credit / re-loan policy.',
  },
  {
    category_id: 6,
    rule_code: 'NO_BUREAU_SETTLEMENT',
    rule_name: 'No bureau settlement history',
    field_name: 'bureau_settlement_flag',
    operator: '=',
    value_type: 'string',
    expected_value: 'No',
    is_mandatory: 1,
    failure_action: 'reject',
    failure_message: 'Credit report shows settlement with another lender.',
  },
  {
    category_id: 6,
    rule_code: 'NO_BUREAU_DEFAULT',
    rule_name: 'No bureau default flag',
    field_name: 'bureau_default_flag',
    operator: '=',
    value_type: 'string',
    expected_value: 'No',
    is_mandatory: 1,
    failure_action: 'reject',
    failure_message: 'Credit report shows default.',
  },
  {
    category_id: 3,
    rule_code: 'NO_INTERNAL_DEFAULT',
    rule_name: 'No internal defaulted loan',
    field_name: 'internal_default_flag',
    operator: '=',
    value_type: 'string',
    expected_value: 'No',
    is_mandatory: 1,
    failure_action: 'reject',
    failure_message: 'Customer has a defaulted loan with us.',
  },
];

async function main() {
  for (const r of RULES) {
    const existing = await db.select('tbl_bre_rules', 'id', 'rule_code = ?', [r.rule_code]);
    if (existing) {
      console.log(`Skip ${r.rule_code} (exists)`);
      continue;
    }
    await db.insert('tbl_bre_rules', {
      ...r,
      is_active: 1,
      created_at: new Date(),
      updated_at: new Date(),
    });
    console.log(`Created ${r.rule_code}`);
  }
  console.log('Done.');
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
