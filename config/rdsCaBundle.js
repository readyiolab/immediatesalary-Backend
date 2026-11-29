const fs = require('fs');
const path = require('path');
const https = require('https');

const RDS_CA_URL =
  'https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem';

function downloadCaBundleToFile(targetPath) {
  return new Promise((resolve, reject) => {
    const fetch = (url) => {
      https
        .get(url, (res) => {
          if (res.statusCode === 301 || res.statusCode === 302) {
            fetch(res.headers.location);
            return;
          }
          if (res.statusCode !== 200) {
            reject(new Error(`HTTP ${res.statusCode} downloading RDS CA bundle`));
            return;
          }
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve(Buffer.concat(chunks)));
        })
        .on('error', reject);
    };
    fetch(RDS_CA_URL).then((pem) => {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, pem);
      resolve(targetPath);
    }, reject);
  });
}

/** Sync download for mysql pool init (blocks briefly). */
function ensureCaBundleSync(caPath) {
  if (fs.existsSync(caPath)) {
    return caPath;
  }
  fs.mkdirSync(path.dirname(caPath), { recursive: true });
  const { execSync } = require('child_process');
  const script = path.join(__dirname, '..', 'scripts', 'download-rds-ca-bundle.js');
  execSync(`node "${script}"`, {
    cwd: path.join(__dirname, '..'),
    stdio: 'inherit',
  });
  if (!fs.existsSync(caPath)) {
    throw new Error(`RDS CA bundle still missing at ${caPath}`);
  }
  return caPath;
}

module.exports = { RDS_CA_URL, downloadCaBundleToFile, ensureCaBundleSync };
