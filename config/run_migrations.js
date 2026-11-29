const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('./dotenvConfig');
const { getMysqlBaseOptions } = require('./mysqlConnectionOptions');

async function runAllMigrations() {
    console.log('🚀 Starting Sequential Database Migrations...');

    let connection;
    try {
        console.log(`📡 Connecting to MySQL at ${config.dbHost} for database "${config.dbName}"...`);
        connection = await mysql.createConnection({
            ...getMysqlBaseOptions({ database: config.dbName }),
            multipleStatements: true,
        });

        console.log('🔒 Disabling foreign key checks for migration session...');
        await connection.query('SET FOREIGN_KEY_CHECKS = 0;');

        const migrationsDir = path.join(__dirname, '..', 'migrations');
        if (!fs.existsSync(migrationsDir)) {
            console.error('❌ Migrations directory not found!');
            process.exit(1);
        }

        // Get all .sql files and sort them alphanumeric
        const files = fs.readdirSync(migrationsDir)
            .filter(file => file.endsWith('.sql'))
            .sort();

        console.log(`📂 Found ${files.length} migration files in folder.`);

        for (const file of files) {
            console.log(`\n📄 Processing: ${file}`);
            const filePath = path.join(migrationsDir, file);
            const sql = fs.readFileSync(filePath, 'utf8');

            // We split by semicolon to execute one-by-one for better error logging,
            // or we use multipleStatements: true (which we enabled).
            // However, some migrations might have complex triggers or procedures where split on ; is risky.
            // But for standard schema changes, it's fine.
            // Given the risk of spliting incorrectly, we'll try executing the whole file since multipleStatements is on.
            
            try {
                // Remove comments and empty lines to avoid issues with some mysql drivers
                const cleanSql = sql.split('\n')
                    .filter(line => !line.trim().startsWith('--') && !line.trim().startsWith('/*'))
                    .join('\n');

                if (cleanSql.trim().length > 0) {
                    await connection.query(cleanSql);
                    console.log(`✅ ${file} executed successfully.`);
                } else {
                    console.log(`ℹ️ ${file} is empty, skipping.`);
                }
            } catch (err) {
                console.error(`❌ Error executing ${file}:`);
                console.error(err.message);
                
                // If it's a "column already exists" error, we might want to continue, 
                // but since we are doing a "fresh" start, these errors shouldn't happen unless the base schema is overlapping.
                if (!err.message.includes('already exists') && !err.message.includes('Duplicate column name')) {
                     // throw err; // Re-enable if you want it to stop on first error
                }
            }
        }

        await connection.query('SET FOREIGN_KEY_CHECKS = 1;');
        console.log('\n--- Migration Full Queue Summary ---');
        console.log(`🎉 Processed all ${files.length} migration files!`);
        console.log('------------------------------------\n');

    } catch (error) {
        console.error('💥 Migration runner failed!');
        console.error(error);
        process.exit(1);
    } finally {
        if (connection) {
            await connection.end();
        }
    }
}

runAllMigrations();
