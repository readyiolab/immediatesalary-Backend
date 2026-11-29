const db = require('../config/database');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');

/** Bootstrap Super Admin — override via env on the server if needed */
const BOOTSTRAP_ADMIN_EMAIL = process.env.BOOTSTRAP_ADMIN_EMAIL || 'admin@immediatesalary.com';
const BOOTSTRAP_ADMIN_PASSWORD = process.env.BOOTSTRAP_ADMIN_PASSWORD || 'Alok@123';
const BOOTSTRAP_ADMIN_NAME = process.env.BOOTSTRAP_ADMIN_NAME || 'Immediate Salary Admin';

const INITIAL_DATA = {
  tbl_roles: [
    { id: 1, role_code: "super_admin", role_name: "Super Admin", description: "Full system access - can manage all features and users", is_active: 1 },
    { id: 2, role_code: "telecaller", role_name: "Telecaller", description: "Application intake and quality check", is_active: 1 },
    { id: 3, role_code: "credit_manager", role_name: "Credit Manager", description: "Eligibility, verification, and personal discussion", is_active: 1 },
    { id: 4, role_code: "underwriter", role_name: "Underwriter / Approver", description: "Loan approval decisions and offer generation", is_active: 1 },
    { id: 5, role_code: "operations", role_name: "Operations (legacy)", description: "Legacy role — use Operations Manager for new staff.", is_active: 0 }
  ],
  // tbl_admins is built at runtime (single Super Admin + bcrypt hash) — see seedData()
  tbl_role_status_access: [
    { role_id: 2, status_code: "draft", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "submitted", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "pending_eligibility", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "pending_pd", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "video_declaration_pending", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "video_declaration_submitted", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "esign_pending", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "esign_completed", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "mandate_pending", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "payment_pending", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "disbursed", can_view: 1, can_update: 1 },
    { role_id: 2, status_code: "closed", can_view: 1, can_update: 0 },
    { role_id: 2, status_code: "rejected", can_view: 1, can_update: 0 },
    { role_id: 2, status_code: "defaulted", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "submitted", can_view: 1, can_update: 1 },
    { role_id: 3, status_code: "under_review", can_view: 1, can_update: 1 },
    { role_id: 3, status_code: "pending_eligibility", can_view: 1, can_update: 1 },
    { role_id: 3, status_code: "pending_pd", can_view: 1, can_update: 1 },
    { role_id: 3, status_code: "returned_to_credit_manager", can_view: 1, can_update: 1 },
    { role_id: 3, status_code: "recommended", can_view: 1, can_update: 1 },
    { role_id: 3, status_code: "rejected", can_view: 1, can_update: 1 },
    { role_id: 3, status_code: "approved", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "offer_sent", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "offer_accepted", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "video_declaration_pending", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "video_declaration_submitted", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "video_declaration_rejected", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "esign_pending", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "esign_completed", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "mandate_pending", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "payment_pending", can_view: 1, can_update: 0 },
    { role_id: 3, status_code: "disbursed", can_view: 1, can_update: 0 },
    { role_id: 4, status_code: "recommended", can_view: 1, can_update: 1 },
    { role_id: 4, status_code: "approved", can_view: 1, can_update: 1 },
    { role_id: 4, status_code: "rejected", can_view: 1, can_update: 1 },
    { role_id: 4, status_code: "offer_sent", can_view: 1, can_update: 1 },
    { role_id: 4, status_code: "offer_accepted", can_view: 1, can_update: 1 },
    { role_id: 4, status_code: "video_declaration_pending", can_view: 1, can_update: 0 },
    { role_id: 4, status_code: "video_declaration_submitted", can_view: 1, can_update: 0 },
    { role_id: 5, status_code: "recommended", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "approved", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "offer_sent", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "offer_accepted", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "video_declaration_pending", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "video_declaration_submitted", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "video_declaration_rejected", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "esign_pending", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "esign_completed", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "mandate_pending", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "payment_pending", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "disbursed", can_view: 1, can_update: 1 },
    { role_id: 5, status_code: "closed", can_view: 1, can_update: 0 },
    { role_id: 5, status_code: "settled", can_view: 1, can_update: 0 }
  ],
  // Loan product + fee catalog retired — CAM + config/loanTermsDefaults.js
  tbl_bre_policies: [
    { id: 1, policy_code: "DEFAULT_ELIGIBILITY", policy_name: "Default Loan Eligibility Policy", policy_description: "Standard eligibility rules for all loan applicants", status: "published", version_no: 1, is_default: 1, is_active: 1 }
  ],
  tbl_settings: [
    // Standard system settings you may want seeded. Add any others as needed.
  ]
};

async function upsertRows(connection, tableName, rows) {
  if (!rows || rows.length === 0) return;
  console.log(`\tSeeding ${tableName} (${rows.length} records)...`);
  for (const row of rows) {
    const fields = Object.keys(row).map(k => `\`${k}\``).join(', ');
    const placeholders = Object.keys(row).map(() => '?').join(', ');
    const values = Object.values(row);
    const updateStr = Object.keys(row)
      .filter(k => k !== 'id')
      .map(k => `\`${k}\` = VALUES(\`${k}\`)`)
      .join(', ');

    await connection.execute(
      `
            INSERT INTO \`${tableName}\` (${fields})
            VALUES (${placeholders})
            ON DUPLICATE KEY UPDATE ${updateStr}
          `,
      values
    );
  }
}

async function seedData() {
  console.log('🌱 Seeding mandatory initial data...');

  try {
    const connection = await db.pool.getConnection();
    await connection.beginTransaction();

    try {
      // Seed roles first (FK for admins)
      await upsertRows(connection, 'tbl_roles', INITIAL_DATA.tbl_roles);

      // Fresh bootstrap: only one Super Admin
      console.log('\tResetting tbl_admins → single Super Admin...');
      await connection.execute('DELETE FROM `tbl_admins`');

      const passwordHash = await bcrypt.hash(BOOTSTRAP_ADMIN_PASSWORD, 10);
      await upsertRows(connection, 'tbl_admins', [
        {
          id: 1,
          uuid: uuidv4(),
          full_name: BOOTSTRAP_ADMIN_NAME,
          email: BOOTSTRAP_ADMIN_EMAIL,
          mobile: '0000000000',
          password: passwordHash,
          role: 'super_admin',
          role_id: 1,
          daily_target: 50,
          status: 'active',
        },
      ]);
      console.log(`\tSuper Admin: ${BOOTSTRAP_ADMIN_EMAIL}`);

      await upsertRows(connection, 'tbl_role_status_access', INITIAL_DATA.tbl_role_status_access);
      await upsertRows(connection, 'tbl_bre_policies', INITIAL_DATA.tbl_bre_policies);
      await upsertRows(connection, 'tbl_settings', INITIAL_DATA.tbl_settings);

      await connection.commit();
      console.log('✅ Mandatory data seeded successfully.');
      console.log(`   Login: ${BOOTSTRAP_ADMIN_EMAIL} (password from BOOTSTRAP_ADMIN_PASSWORD / default bootstrap)`);
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }

    // Module permissions + normalized workflow status (idempotent)
    const { seedRolePresets } = require('./seed_role_presets');
    await seedRolePresets();
  } catch (error) {
    console.error('❌ Data seeding failed:', error.message);
    throw error;
  }
}

// Allow running independently
if (require.main === module) {
  seedData()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}

module.exports = { seedData, BOOTSTRAP_ADMIN_EMAIL };
