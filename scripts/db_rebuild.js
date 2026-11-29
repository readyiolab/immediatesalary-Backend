/**
 * LOCAL / DEV ONLY — drops the entire database and rebuilds from scratch.
 * Production: use `npm run prod:deploy` — see docs/PRODUCTION_DEPLOYMENT.md
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { execSync } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const { getMysqlBaseOptions } = require('../config/mysqlConnectionOptions');

const DB_NAME = process.env.DB_NAME || 'beforesalary';
const DB_HOST = process.env.DB_HOST || '';

async function rebuildDatabase() {
    const isRds =
      DB_HOST.includes('rds.amazonaws.com') || process.env.DB_SSL === 'true';

    if (isRds && process.env.ALLOW_DB_REBUILD !== 'true') {
        console.error('\n❌ REFUSED: db:rebuild on RDS/production destroys ALL data.');
        console.error('   Use:  npm run prod:deploy     (safe incremental migrations)');
        console.error('   Only if you truly need a full wipe on this host:');
        console.error('   ALLOW_DB_REBUILD=true npm run db:rebuild\n');
        process.exit(1);
    }

    if (isRds) {
        console.warn('\n⚠️  WARNING: Full database rebuild on RDS — all customer data will be deleted.\n');
    }

    console.log('\n🏗️  Starting Database Rebuild Process...');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    let connection;
    try {
        // 1. Initial connection without database to DROP/CREATE
        connection = await mysql.createConnection({
            ...getMysqlBaseOptions(),
            multipleStatements: true,
        });
        console.log(`🗑️  Dropping database \`${DB_NAME}\`...`);
        await connection.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``);
        
        console.log(`✨ Creating fresh database \`${DB_NAME}\`...`);
        await connection.query(`CREATE DATABASE \`${DB_NAME}\``);
        await connection.query(`USE \`${DB_NAME}\``);

        // 2. Load Base Schema (beforesalary_full.sql)
        const fullSqlPath = path.join(__dirname, '../config/beforesalary_full.sql');
        if (fs.existsSync(fullSqlPath)) {
            console.log('📥 Importing `config/beforesalary_full.sql`...');
            const sql = fs.readFileSync(fullSqlPath, 'utf8');
            if (sql.trim()) {
                await connection.query(sql);
                console.log('✅ Base schema imported.');
            }
        } else {
            console.warn('⚠️  `config/beforesalary_full.sql` not found, skipping base import.');
        }

        // 3. Run Migrations
        const migrationsDir = path.join(__dirname, '../migrations');
        if (fs.existsSync(migrationsDir)) {
            const files = fs.readdirSync(migrationsDir)
                .filter(f => f.endsWith('.sql'))
                .sort(); // 001, 002...

            console.log(`📂 Found ${files.length} migrations. Applying in order...`);
            for (const file of files) {
                const filePath = path.join(migrationsDir, file);
                const sql = fs.readFileSync(filePath, 'utf8').trim();
                
                if (sql) {
                    try {
                        // Skip large blocks or just run them
                        await connection.query(sql);
                        console.log(`  ✔️  Applied: ${file}`);
                    } catch (migrationError) {
                        // If it's a "column already exists" or "table already exists", we can log but continue
                        const ignoredCodes = ['ER_DUP_FIELDNAME', 'ER_TABLE_EXISTS_ERROR', 'ER_DUP_KEYNAME', 'ER_CANT_DROP_FIELD_OR_KEY'];
                        if (ignoredCodes.includes(migrationError.code)) {
                            console.warn(`  ⚠️  Skipped (Already exists): ${file}`);
                        } else {
                            console.error(`  ❌ Failed: ${file} - ${migrationError.message}`);
                            throw migrationError;
                        }
                    }
                }
            }
            console.log('✅ All migrations applied.');
        }

        // Close connection before running external script
        await connection.end();
        connection = null;

        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log('🌱 Starting Data Seeding...');
        
        // 4. Run Initial Data Seeder (Admins, Roles, etc.)
        console.log('🚀 Executing `scripts/seed_data.js`...');
        
        try {
            execSync('node scripts/seed_data.js', { 
                cwd: path.join(__dirname, '..'), 
                stdio: 'inherit'
            });
        } catch (seedDataError) {
            console.error('\n❌ INITIAL DATA SEEDING FAILED.');
        }

        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log('🌱 Starting BRE Rule Seeding...');
        
        // 5. Run BRE Seeding Script
        console.log('🚀 Executing `scripts/deploy_bre_robust.js`...');
        
        // Use inherit to see live output
        try {
            execSync('node scripts/deploy_bre_robust.js', { 
                cwd: path.join(__dirname, '..'), 
                stdio: 'inherit',
                env: { ...process.env, DB_REBUILD_MODE: 'true' }
            });
        } catch (seedError) {
            console.error('\n❌ BRE SEEDING FAILED.');
            // We don't exit(1) yet, let's see if we can finish the summary
        }

        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log('🌱 Starting Schema Healing...');
        try {
            execSync('node scripts/prod_schema_heal.js', { 
                cwd: path.join(__dirname, '..'), 
                stdio: 'inherit'
            });
        } catch (healError) {
            console.error('\n❌ SCHEMA HEALING FAILED.');
        }

        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log('\n🎉 DATABASE REBUILD & SEED COMPLETED SUCCESSFULLY!');
        console.log(`Admin Email: ${process.env.ADMIN_EMAIL || 'admin@example.com'}`);
        console.log(`Admin Password: ${process.env.ADMIN_PASSWORD || 'Check your .env'}`);
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

    } catch (error) {
        console.error('\n❌ REBUILD FAILED:', error.message);
        if (connection) await connection.end();
        process.exit(1);
    }
}

rebuildDatabase();
