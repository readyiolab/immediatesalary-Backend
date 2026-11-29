#!/usr/bin/env node

/**
 * ============================================================
 *  CLIENT SETUP SCRIPT
 * ============================================================
 *  Run this AFTER a fresh database rebuild (npm run db:rebuild)
 *  to create the client's super_admin account interactively.
 *
 *  Usage:
 *    node scripts/client_setup.js
 *
 *  Or with args (non-interactive):
 *    node scripts/client_setup.js --email client@company.com --password SecurePass123 --name "John Doe" --company "ABC Finance"
 * ============================================================
 */

const readline = require('readline');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const mysql = require('mysql2/promise');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

// ─── Parse CLI args for non-interactive mode ───
function parseArgs() {
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--') && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      args[argv[i].replace('--', '')] = argv[i + 1];
      i++;
    }
  }
  return args;
}

// ─── Interactive prompt helper ───
function createPrompt() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return {
    ask: (question) => new Promise((resolve) => {
      rl.question(question, (answer) => resolve(answer.trim()));
    }),
    askHidden: (question) => new Promise((resolve) => {
      // For password — disable echo
      process.stdout.write(question);
      const stdin = process.stdin;
      const wasRaw = stdin.isRaw;
      if (stdin.setRawMode) stdin.setRawMode(true);
      stdin.resume();

      let password = '';
      const onData = (ch) => {
        const c = ch.toString('utf8');
        if (c === '\n' || c === '\r' || c === '\u0004') {
          if (stdin.setRawMode) stdin.setRawMode(wasRaw);
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          resolve(password);
        } else if (c === '\u0003') {
          // Ctrl+C
          process.exit(1);
        } else if (c === '\u007f' || c === '\b') {
          // Backspace
          if (password.length > 0) {
            password = password.slice(0, -1);
            process.stdout.write('\b \b');
          }
        } else {
          password += c;
          process.stdout.write('*');
        }
      };

      stdin.on('data', onData);
    }),
    close: () => rl.close(),
  };
}

// ─── Validation helpers ───
function validateEmail(email) {
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return re.test(email);
}

function validatePassword(password) {
  if (password.length < 6) return 'Password must be at least 6 characters';
  return null;
}

// ─── Main Setup ───
async function clientSetup() {
  console.log('\n');
  console.log('╔════════════════════════════════════════════════════════╗');
  console.log('║           🚀  CLIENT SETUP WIZARD  🚀                ║');
  console.log('║                                                        ║');
  console.log('║  This will create the initial Super Admin account      ║');
  console.log('║  for your new client deployment.                       ║');
  console.log('╚════════════════════════════════════════════════════════╝');
  console.log('');

  const cliArgs = parseArgs();
  let email, password, fullName, companyName, mobile;

  // ─── Check if running in non-interactive mode (CLI args provided) ───
  if (cliArgs.email && cliArgs.password) {
    email = cliArgs.email;
    password = cliArgs.password;
    fullName = cliArgs.name || 'System Admin';
    companyName = cliArgs.company || '';
    mobile = cliArgs.mobile || '';
    console.log('📋 Running in non-interactive mode (args provided)');
  } else {
    // ─── Interactive Mode ───
    const prompt = createPrompt();

    try {
      companyName = await prompt.ask('🏢 Company/Client Name: ');

      // Get admin full name
      fullName = await prompt.ask('👤 Admin Full Name: ');
      if (!fullName) fullName = 'System Admin';

      // Get email
      while (true) {
        email = await prompt.ask('📧 Admin Email: ');
        if (validateEmail(email)) break;
        console.log('   ❌ Invalid email format. Try again.');
      }

      // Get mobile (optional)
      mobile = await prompt.ask('📱 Admin Mobile (optional, press Enter to skip): ');

      // Get password (hidden input)
      while (true) {
        password = await prompt.askHidden('🔑 Admin Password (min 6 chars): ');
        const err = validatePassword(password);
        if (err) {
          console.log(`   ❌ ${err}. Try again.`);
          continue;
        }
        const confirm = await prompt.askHidden('🔑 Confirm Password: ');
        if (password !== confirm) {
          console.log('   ❌ Passwords do not match. Try again.');
          continue;
        }
        break;
      }

      prompt.close();
    } catch (err) {
      prompt.close();
      throw err;
    }
  }

  // ─── Summary ───
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('📋 Setup Summary:');
  console.log(`   Company:  ${companyName || '(not set)'}`);
  console.log(`   Name:     ${fullName}`);
  console.log(`   Email:    ${email}`);
  console.log(`   Mobile:   ${mobile || '(not set)'}`);
  console.log(`   Password: ${'*'.repeat(password.length)}`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  // ─── Connect to DB ───
  const dbConfig = {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASS || '',
    database: process.env.DB_NAME || 'beforesalary',
    multipleStatements: true,
  };

  let connection;
  try {
    connection = await mysql.createConnection(dbConfig);
    console.log('✅ Connected to database.');
  } catch (err) {
    console.error('❌ Failed to connect to database:', err.message);
    console.error('   Make sure you have run `npm run db:rebuild` first!');
    process.exit(1);
  }

  try {
    await connection.beginTransaction();

    // ─── Step 1: Ensure roles exist ───
    console.log('📦 Verifying roles exist...');
    const [existingRoles] = await connection.execute('SELECT COUNT(*) as cnt FROM tbl_roles');
    if (existingRoles[0].cnt === 0) {
      console.log('   ⚠️  No roles found. Seeding default roles...');
      const roles = [
        { id: 1, role_code: 'super_admin', role_name: 'Super Admin', description: 'Full system access - can manage all features and users', is_active: 1 },
        { id: 2, role_code: 'telecaller', role_name: 'Telecaller', description: 'Application intake and quality check', is_active: 1 },
        { id: 3, role_code: 'credit_manager', role_name: 'Credit Manager', description: 'Eligibility, verification, and personal discussion', is_active: 1 },
        { id: 4, role_code: 'underwriter', role_name: 'Underwriter / Approver', description: 'Loan approval decisions and offer generation', is_active: 1 },
        { id: 5, role_code: 'operations', role_name: 'Operations (legacy)', description: 'Legacy role — use Operations Manager for new staff.', is_active: 0 },
      ];

      for (const role of roles) {
        await connection.execute(
          'INSERT INTO tbl_roles (id, role_code, role_name, description, is_active) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE role_name = VALUES(role_name)',
          [role.id, role.role_code, role.role_name, role.description, role.is_active]
        );
      }
      console.log('   ✅ Default roles seeded.');
    } else {
      console.log(`   ✅ ${existingRoles[0].cnt} roles already exist.`);
    }

    // ─── Step 2: Check if admin already exists ───
    const [existingAdmin] = await connection.execute(
      'SELECT id, email FROM tbl_admins WHERE email = ?', [email]
    );

    if (existingAdmin.length > 0) {
      console.log(`\n⚠️  Admin with email "${email}" already exists (ID: ${existingAdmin[0].id}).`);
      console.log('   Updating password...');

      const hashedPassword = await bcrypt.hash(password, 10);
      await connection.execute(
        'UPDATE tbl_admins SET password = ?, full_name = ?, status = ?, updated_at = NOW() WHERE email = ?',
        [hashedPassword, fullName, 'active', email]
      );
      console.log('   ✅ Admin password updated.');
    } else {
      // ─── Step 3: Create new super_admin ───
      console.log('🔐 Hashing password...');
      const hashedPassword = await bcrypt.hash(password, 10);
      const uuid = uuidv4();

      const adminData = {
        uuid,
        full_name: fullName,
        email,
        mobile: mobile || '',
        password: hashedPassword,
        role: 'super_admin',
        role_id: 1,
        created_by: null,
        status: 'active',
        is_email_verified: 0,
        two_factor_enabled: 0,
      };

      const fields = Object.keys(adminData).map(k => `\`${k}\``).join(', ');
      const placeholders = Object.keys(adminData).map(() => '?').join(', ');
      const values = Object.values(adminData);

      await connection.execute(
        `INSERT INTO tbl_admins (${fields}) VALUES (${placeholders})`,
        values
      );

      console.log('   ✅ Super Admin account created!');
    }

    // ─── Step 4: Store company name in settings (if provided) ───
    if (companyName) {
      try {
        await connection.execute(
          `INSERT INTO tbl_settings (\`key\`, \`value\`, category, description, updated_at)
           VALUES ('company_name', ?, 'general', 'Client company name', NOW())
           ON DUPLICATE KEY UPDATE \`value\` = VALUES(\`value\`), updated_at = NOW()`,
          [companyName]
        );
        console.log('   ✅ Company name saved to settings.');
      } catch (settingsErr) {
        // Settings table might have different schema, not critical
        console.warn('   ⚠️  Could not save company name to settings:', settingsErr.message);
      }
    }

    await connection.commit();

    // ─── Done! ───
    console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('🎉 CLIENT SETUP COMPLETE!');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log(`   📧 Login Email:    ${email}`);
    console.log(`   🔑 Login Password: (the one you just entered)`);
    console.log(`   👤 Role:           Super Admin`);
    console.log('');
    console.log('   You can now start the server with: npm start');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  } catch (error) {
    await connection.rollback();
    console.error('\n❌ CLIENT SETUP FAILED:', error.message);
    console.error(error.stack);
    process.exit(1);
  } finally {
    await connection.end();
  }
}

clientSetup();
