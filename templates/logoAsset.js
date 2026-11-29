const fs = require('fs');
const path = require('path');
const brand = require('../utils/brand');

/** Replace templates/assets/logo*.png when the final logo arrives. */
const LOGO_SOURCE_URL = process.env.EMAIL_LOGO_URL || null;

const LOGO_PNG_PATH = path.join(__dirname, 'assets', 'logo.png');
const LOGO_SM_PNG_PATH = path.join(__dirname, 'assets', 'logo-sm.png');
const LOGO_WEBP_PATH = path.join(__dirname, 'assets', 'logo.webp');

let cachedLogoDataUri = null;
let cachedLogoPdfDataUri = null;

function resolveLogoFile() {
    if (fs.existsSync(LOGO_PNG_PATH)) return LOGO_PNG_PATH;
    if (fs.existsSync(LOGO_WEBP_PATH)) return LOGO_WEBP_PATH;
    throw new Error(`Logo file missing. Expected ${LOGO_PNG_PATH}`);
}

function getLogoMimeType(logoPath) {
    return logoPath.endsWith('.png') ? 'image/png' : 'image/webp';
}

/** Embedded logo for templates — local asset under templates/assets. */
function getLogoDataUri() {
    if (!cachedLogoDataUri) {
        const logoPath = resolveLogoFile();
        const buf = fs.readFileSync(logoPath);
        cachedLogoDataUri = `data:${getLogoMimeType(logoPath)};base64,${buf.toString('base64')}`;
    }
    return cachedLogoDataUri;
}

/** Small embedded logo for PDF — keeps HTML lightweight for headless Chrome. */
function getLogoDataUriForPdf() {
    if (!cachedLogoPdfDataUri) {
        const logoPath = fs.existsSync(LOGO_SM_PNG_PATH) ? LOGO_SM_PNG_PATH : resolveLogoFile();
        const buf = fs.readFileSync(logoPath);
        cachedLogoPdfDataUri = `data:image/png;base64,${buf.toString('base64')}`;
    }
    return cachedLogoPdfDataUri;
}

function getLogoHtml(relativePath = null) {
    const src = relativePath || getLogoDataUri();
    const alt = brand.logoAlt || 'Immediate Salary';
    return `<img src="${src}" alt="${alt}" style="height:48px;width:auto;max-width:220px;object-fit:contain;display:block;margin-bottom:8px;" />`;
}

function copyLogoToDir(targetDir) {
    const logoPath = resolveLogoFile();
    const ext = path.extname(logoPath);
    const dest = path.join(targetDir, `logo${ext}`);
    fs.copyFileSync(logoPath, dest);
    return `logo${ext}`;
}

module.exports = {
    getLogoHtml,
    getLogoDataUri,
    getLogoDataUriForPdf,
    copyLogoToDir,
    LOGO_SOURCE_URL,
};
