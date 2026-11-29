const fs = require('fs');
const path = require('path');

/** Source: https://res.cloudinary.com/dbyjiqjui/image/upload/v1789722867/noc-sign_kiywm1.png */
const NOC_SIGN_SOURCE_URL =
  'https://res.cloudinary.com/dbyjiqjui/image/upload/v1789722867/noc-sign_kiywm1.png';

const NOC_SIGN_PATH = path.join(__dirname, 'assets', 'noc-sign.png');

let cachedNocSignDataUri = null;

function getNocSignDataUri() {
  if (!cachedNocSignDataUri) {
    if (!fs.existsSync(NOC_SIGN_PATH)) {
      throw new Error(`NOC signature asset missing. Expected ${NOC_SIGN_PATH}`);
    }
    const buf = fs.readFileSync(NOC_SIGN_PATH);
    cachedNocSignDataUri = `data:image/png;base64,${buf.toString('base64')}`;
  }
  return cachedNocSignDataUri;
}

function getNocSignHtml(options = {}) {
  const height = options.height || 88;
  const src = getNocSignDataUri();
  // White matte behind the asset so a black-canvas PNG does not print as a black box
  return `<img src="${src}" alt="Authorized Signatory" style="height:${height}px;width:auto;max-width:220px;object-fit:contain;display:block;background:#ffffff;padding:4px 6px;" />`;
}

module.exports = {
  getNocSignDataUri,
  getNocSignHtml,
  NOC_SIGN_SOURCE_URL,
  NOC_SIGN_PATH,
};
