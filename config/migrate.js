const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('./dotenvConfig');
const { getMysqlBaseOptions } = require('./mysqlConnectionOptions');

async function runMigration() {
    console.log('\n🚀 Starting Incremental Database Migration...');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    let connection;
    try {
        console.log(`📡 Connecting to MySQL at ${config.dbHost}...`);
        connection = await mysql.createConnection({
            ...getMysqlBaseOptions(),
            multipleStatements: true,
        });

        console.log(`🛠️ Using database "${config.dbName}"...`);
        await connection.query(`CREATE DATABASE IF NOT EXISTS \`${config.dbName}\`;`);
        await connection.query(`USE \`${config.dbName}\`;`);

        // 1. Ensure tracking table exists
        await connection.query(`
            CREATE TABLE IF NOT EXISTS \`tbl_migrations\` (
                \`id\` INT AUTO_INCREMENT PRIMARY KEY,
                \`filename\` VARCHAR(255) UNIQUE NOT NULL,
                \`applied_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB;
        `);

        // 2. Fetch applied migrations
        const [rows] = await connection.query('SELECT filename FROM tbl_migrations');
        const appliedMigrations = new Set(rows.map(r => r.filename));

        // 3. Scan migrations directory
        const migrationsDir = path.join(__dirname, '../migrations');
        if (!fs.existsSync(migrationsDir)) {
            console.warn('⚠️ Migrations directory not found.');
            return;
        }

        const migrationFiles = fs.readdirSync(migrationsDir)
            .filter(f => f.endsWith('.sql'))
            .sort();

        // 4. Check if we need to run the full schema first (for fresh installs)
        const [tableCheck] = await connection.query(`SHOW TABLES LIKE 'tbl_users'`);
        if (tableCheck.length === 0) {
            const fullSchemaPath = path.join(__dirname, 'beforesalary_full.sql');
            if (fs.existsSync(fullSchemaPath)) {
                console.log('📥 Fresh Install Detected. Applying base schema...');
                const fullSql = fs.readFileSync(fullSchemaPath, 'utf8');
                await connection.query('SET FOREIGN_KEY_CHECKS = 0;');
                
                // Split and run to handle errors gracefully like before
                const statements = fullSql.split(';').map(s => s.trim()).filter(s => s.length > 0);
                for (let stmt of statements) {
                    try {
                        await connection.query(stmt);
                    } catch (e) {
                        if (!e.message.includes('already exists') && !e.message.includes('Duplicate column')) {
                            throw e;
                        }
                    }
                }
                
                await connection.query('SET FOREIGN_KEY_CHECKS = 1;');
                console.log('✅ Base schema applied.');
                
                // We don't mark individual files as applied if we run the full schema, 
                // but usually, migrations folder contains updates. 
                // Let's assume files 001-036 are already in the full schema.
            }
        }

        // 5. Run pending migrations
        let runCount = 0;
        console.log(`📂 Found ${migrationFiles.length} migration files. Checking for updates...`);

        for (const file of migrationFiles) {
            if (!appliedMigrations.has(file)) {
                console.log(`⏳ Applying: ${file}...`);
                const filePath = path.join(migrationsDir, file);
                let sql = fs.readFileSync(filePath, 'utf8');
                
                if (sql.trim()) {
                    // Pre-process SQL for MySQL compatibility (especially for RDS)
                    // 0. Drop hardcoded USE db — connection is already on config.dbName
                    sql = sql.replace(/^\s*USE\s+[`']?[\w-]+[`']?\s*;?\s*$/gim, '');
                    // 1. Remove "IF NOT EXISTS" from ADD COLUMN (standard MySQL doesn't support this)
                    sql = sql.replace(/ADD COLUMN IF NOT EXISTS/gi, 'ADD COLUMN');
                    sql = sql.replace(/ADD IF NOT EXISTS/gi, 'ADD');
                    // 2. Remove "IF EXISTS" from DROP COLUMN
                    sql = sql.replace(/DROP COLUMN IF EXISTS/gi, 'DROP COLUMN');
                    // 3. Remove "IF NOT EXISTS" from INDEX and CONSTRAINT creation
                    sql = sql.replace(/CREATE INDEX IF NOT EXISTS/gi, 'CREATE INDEX');
                    sql = sql.replace(/CREATE UNIQUE INDEX IF NOT EXISTS/gi, 'CREATE UNIQUE INDEX');
                    sql = sql.replace(/ADD INDEX IF NOT EXISTS/gi, 'ADD INDEX');
                    sql = sql.replace(/ADD UNIQUE INDEX IF NOT EXISTS/gi, 'ADD UNIQUE INDEX');
                    sql = sql.replace(/FOREIGN KEY IF NOT EXISTS/gi, 'FOREIGN KEY');
                    sql = sql.replace(/ADD CONSTRAINT (.*?) IF NOT EXISTS/gi, 'ADD CONSTRAINT $1');
                    // Stay on target DB even if a statement tried to switch
                    await connection.query(`USE \`${config.dbName}\`;`);
                    await connection.query('SET FOREIGN_KEY_CHECKS = 0;');
                    await connection.query("SET SESSION sql_mode = '';");
                    try {
                        // Remove all SQL comments (single-line and multi-line) before splitting
                        const cleanSql = sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
                        
                        // Some files might have multiple statements separated by ;
                        const statements = cleanSql.split(';')
                            .map(s => s.trim())
                            .filter(s => s.length > 0);

                        for (const statement of statements) {
                            try {
                                await connection.query(statement);
                            } catch (stmtErr) {
                                const msg = stmtErr.message;
                                if (
                                    msg.includes('already exists') || 
                                    msg.includes('Duplicate column') ||
                                    msg.includes('Duplicate key') ||
                                    msg.includes('Duplicate foreign key') ||
                                    msg.includes("Can't write; duplicate key")
                                ) {
                                    console.warn(`  - Sub-statement already applied, skipping.`);
                                } else {
                                    throw stmtErr;
                                }
                            }
                        }

                        await connection.query(`USE \`${config.dbName}\`;`);
                        await connection.query(
                            'INSERT IGNORE INTO tbl_migrations (filename) VALUES (?)',
                            [file]
                        );
                        console.log(`✅ Success: ${file}`);
                        runCount++;
                    } catch (err) {
                        console.error(`❌ Failed: ${file}`);
                        console.error(err.message);
                        throw err;
                    } finally {
                        await connection.query(`USE \`${config.dbName}\`;`);
                        await connection.query('SET FOREIGN_KEY_CHECKS = 1;');
                    }
                }
            }
        }

        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        console.log(`🎉 Migration Completed. ${runCount} new scripts applied.`);
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

        // Always apply built-in role permission presets (idempotent)
        try {
            await connection.end();
            connection = null;
            const { seedRolePresets } = require('../scripts/seed_role_presets');
            await seedRolePresets();
        } catch (seedErr) {
            console.error('⚠️ Role preset seed warning:', seedErr.message);
        }

        // Close the shared pool from seed_role_presets / database.js so Node can exit
        // (open keepAlive sockets otherwise hang CI/deploy SSH forever).
        try {
            const db = require('./database');
            await db.pool.end();
        } catch (_) {
            // pool may not have been created if seeding was skipped
        }
        process.exit(0);

    } catch (error) {
        console.error('\n💥 MIGRATION FAILED:', error.message);
        process.exit(1);
    } finally {
        if (connection) await connection.end();
    }
}

runMigration();
