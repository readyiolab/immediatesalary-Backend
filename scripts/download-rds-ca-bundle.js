/**
 * Download AWS RDS global CA bundle for mysql2 SSL (VERIFY_IDENTITY).
 * https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html
 */
const fs = require('fs');
const path = require('path');
const https = require('https');

const URL =
  'https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem';
const OUT_DIR = path.join(__dirname, '..', 'certs');
const OUT_FILE = path.join(OUT_DIR, 'global-bundle.pem');

function download(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        if (res.statusCode === 301 || res.statusCode === 302) {
          return download(res.headers.location).then(resolve).catch(reject);
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} for ${url}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      })
      .on('error', reject);
  });
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`Downloading ${URL} ...`);
  const pem = await download(URL);
  fs.writeFileSync(OUT_FILE, pem);
  console.log(`✅ Saved ${OUT_FILE}`);
}

main().catch((err) => {
  console.error('❌', err.message);
  process.exit(1);
});
