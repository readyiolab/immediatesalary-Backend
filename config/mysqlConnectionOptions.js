const fs = require('fs');
const path = require('path');
const {
  dbHost,
  dbUser,
  dbPass,
  dbName,
  dbPort,
  dbSsl,
  dbSslCa,
} = require('./dotenvConfig');

const { ensureCaBundleSync } = require('./rdsCaBundle');

const DEFAULT_CA_RELATIVE = './certs/global-bundle.pem';

function resolveCaPath() {
  const configured = dbSslCa || DEFAULT_CA_RELATIVE;
  if (path.isAbsolute(configured)) return configured;
  const cwdPath = path.resolve(process.cwd(), configured);
  if (fs.existsSync(cwdPath)) return cwdPath;
  return path.resolve(__dirname, '..', configured);
}

/**
 * RDS SSL (VERIFY_IDENTITY equivalent for mysql2).
 * Set DB_SSL=true and place CA bundle at DB_SSL_CA (default: ./certs/global-bundle.pem).
 */
function buildMysqlSslOptions() {
  if (!dbSsl) return undefined;

  let caPath = resolveCaPath();
  if (!fs.existsSync(caPath)) {
    console.warn(`[DB] RDS CA not found — downloading to ${caPath} ...`);
    caPath = ensureCaBundleSync(caPath);
  }

  return {
    ca: fs.readFileSync(caPath),
    rejectUnauthorized: true,
  };
}

/** Base options for pool / connection (host, auth, port, optional SSL). */
function getMysqlBaseOptions(overrides = {}) {
  const options = {
    host: dbHost || 'localhost',
    user: dbUser || 'root',
    password: dbPass || '',
    port: dbPort || 3306,
    charset: 'utf8mb4',
    ...overrides,
  };

  const ssl = buildMysqlSslOptions();
  if (ssl) {
    options.ssl = ssl;
  }

  return options;
}

/** Pool options including database name. */
function getMysqlPoolOptions(overrides = {}) {
  return getMysqlBaseOptions({
    database: dbName || 'beforesalary',
    ...overrides,
  });
}

module.exports = {
  buildMysqlSslOptions,
  getMysqlBaseOptions,
  getMysqlPoolOptions,
  resolveCaPath,
};
