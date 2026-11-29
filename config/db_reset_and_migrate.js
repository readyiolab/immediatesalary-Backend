const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('./dotenvConfig');
const child_process = require('child_process');
const util = require('util');
const exec = util.promisify(child_process.exec);

async function wipeDatabaseAndRebuild() {
    console.log('🚨 INIT: System format requested. Torching all local data...');

    let connection;
    try {
        console.log(`📡 Connecting to MySQL without a default database...`);
        // Note: we connect to the server, not a specific database yet.
        connection = await mysql.createConnection({
            host: 'localhost',
            user: config.dbUser,
            password: config.dbPass,
            multipleStatements: true
        });

        const dbName = config.dbName;
        
        console.log(`💥 WAITING to completely drop database \`${dbName}\`...`);
        await connection.query(`DROP DATABASE IF EXISTS \`${dbName}\`;`);
        console.log(`🗑️ Database \`${dbName}\` dropped effectively.`);

        console.log(`🏗️ Recreating clean empty database \`${dbName}\`...`);
        await connection.query(`CREATE DATABASE \`${dbName}\`;`);
        
        // We close the initial connection because subsequent scripts manage their own connections
        await connection.end();
        console.log(`✅ Base initialization finished. Closed raw connection.`);

        // Now run the original `beforesalary_full.sql` loader
        console.log(`\n⏳ RUNNING base schema (migrate.js): This might take a minute...`);
        const { stdout: stdout1, stderr: stderr1 } = await exec(`node ${path.join(__dirname, 'migrate.js')}`);
        if(stdout1) console.log(stdout1);
        if(stderr1) console.error(stderr1);
        
        // Next run the migrations runner securely
        console.log(`\n⏳ RUNNING migration queue (run_migrations.js)...`);
        const { stdout: stdout2, stderr: stderr2 } = await exec(`node ${path.join(__dirname, 'run_migrations.js')}`);
        if(stdout2) console.log(stdout2);
        if(stderr2) console.error(stderr2);

        console.log(`\n🎉 COMPLETION: Factory reset complete! The database has been cleanly formatted and functionally rebuilt.`);

    } catch (error) {
        console.error('\n💥 Critical failure during fresh database initialization!');
        console.error(error.message);
        if (connection) {
            await connection.end();
        }
        process.exit(1);
    } 
}

wipeDatabaseAndRebuild();
