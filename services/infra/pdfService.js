const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const puppeteer = require('puppeteer');
const { PDFDocument } = require('pdf-lib');
const { getLogoDataUriForPdf } = require('../../templates/logoAsset');

const execFileAsync = promisify(execFile);

const CLI_TIMEOUT_MS = 60000;
const STALE_TMP_MAX_AGE_MS = 30 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
const PDF_CACHE_TTL_MS = 5 * 60 * 1000;
const PDF_CACHE_MAX = 32;
const DEFAULT_PAGE_MARGINS = {
    top: '10mm',
    right: '10mm',
    bottom: '10mm',
    left: '10mm',
};
const PAGE_MARGIN_RE = /^\d+(?:\.\d+)?(?:mm|cm|in|pt|px)$/;

const pdfCache = new Map();
let lastCleanupAt = 0;
let sharedBrowserPromise = null;
let sharedBrowserExecutable = null;

function findSystemChrome() {
    const platform = os.platform();
    const candidates = [];

    if (platform === 'win32') {
        const localAppData = process.env.LOCALAPPDATA || '';
        const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
        const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
        candidates.push(
            path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
        );
    } else if (platform === 'darwin') {
        candidates.push(
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium'
        );
    } else {
        candidates.push(
            '/usr/bin/google-chrome-stable',
            '/usr/bin/google-chrome',
            '/usr/bin/chromium-browser',
            '/usr/bin/chromium',
            '/snap/bin/chromium'
        );
    }

    return candidates.find((candidate) => {
        try {
            return fs.existsSync(candidate);
        } catch {
            return false;
        }
    }) || null;
}

function resolveChromeForPuppeteer() {
    if (process.env.PUPPETEER_EXECUTABLE_PATH) {
        return process.env.PUPPETEER_EXECUTABLE_PATH;
    }

    if (os.platform() === 'linux') {
        return findSystemChrome();
    }

    try {
        const bundled = puppeteer.executablePath();
        if (bundled && fs.existsSync(bundled)) {
            return bundled;
        }
    } catch {
        // ignore
    }

    return findSystemChrome();
}

function toFileUrl(filePath) {
    const normalized = filePath.replace(/\\/g, '/');
    return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
}

function normalizePageMargins(pageMargins = DEFAULT_PAGE_MARGINS) {
    const margins = {};
    for (const side of ['top', 'right', 'bottom', 'left']) {
        const value = pageMargins[side];
        if (typeof value !== 'string' || !PAGE_MARGIN_RE.test(value)) {
            throw new Error(`Invalid PDF page margin: ${side}`);
        }
        margins[side] = value;
    }
    return margins;
}

function sanitizeHtmlForPdf(htmlContent, { keepLogo = true, pageMargins = DEFAULT_PAGE_MARGINS } = {}) {
    const logoDataUri = getLogoDataUriForPdf();
    const margins = normalizePageMargins(pageMargins);
    const pageRule = `@page { size: A4 portrait; margin: ${margins.top} ${margins.right} ${margins.bottom} ${margins.left}; }`;

    let html = htmlContent
        .replace(/position:\s*fixed/gi, 'position: absolute')
        .replace(/<div class="watermark">[\s\S]*?<\/div>\s*/gi, '')
        .replace(/<div class="footer">[\s\S]*?<\/div>\s*/gi, '')
        .replace(/@import[^;]+;/gi, '')
        .replace(/@page\s*\{[^}]*\}/gi, pageRule)
        .replace(/<a\s+href="[^"]*"([^>]*)>/gi, '<span$1>')
        .replace(/<\/a>/gi, '</span>')
        // Shrink only the header logo; other embedded images (e.g. the NOC signature) must pass through
        .replace(
            /<img\s+src="data:image\/[^"]+"(\s+alt="Immediate Salary")/g,
            `<img src="${logoDataUri}"$1`
        );

    if (!keepLogo) {
        html = html.replace(/<img[^>]*alt="Immediate Salary"[^>]*>\s*/gi, '');
    }

    return html;
}

function readPdfOutput(pdfPath) {
    if (!fs.existsSync(pdfPath)) {
        return null;
    }
    const stats = fs.statSync(pdfPath);
    if (stats.size <= 100) {
        return null;
    }
    return fs.readFileSync(pdfPath);
}

function getChromeCliArgs(pdfPath, htmlPath, userDataDir) {
    return [
        '--headless=old',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-software-rasterizer',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-default-apps',
        '--disable-translate',
        '--disable-extensions',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${userDataDir}`,
        `--print-to-pdf=${pdfPath}`,
        toFileUrl(htmlPath),
    ];
}

function splitHtmlIntoPages(htmlContent) {
    const styleMatch = htmlContent.match(/<style>[\s\S]*?<\/style>/i);
    const styles = styleMatch ? styleMatch[0] : '';
    const pageRegex = /<div class="page">([\s\S]*?)<\/div>\s*(?=<div class="page-break">|<\/body>)/gi;
    const pages = [];
    let match = pageRegex.exec(htmlContent);

    while (match) {
        pages.push(
            `<!DOCTYPE html><html><head><meta charset="UTF-8">${styles}</head><body><div class="page">${match[1]}</div></body></html>`
        );
        match = pageRegex.exec(htmlContent);
    }

    return pages.length > 0 ? pages : [htmlContent];
}

function createWorkDir() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lendigo-pdf-'));
    const userDataDir = path.join(tmpDir, 'chrome-profile');
    fs.mkdirSync(userDataDir, { recursive: true });
    return { tmpDir, userDataDir };
}

function writeHtmlBundle(htmlContent) {
    const { tmpDir, userDataDir } = createWorkDir();
    const htmlPath = path.join(tmpDir, 'document.html');
    const pdfPath = path.join(tmpDir, 'document.pdf');
    fs.writeFileSync(htmlPath, htmlContent, 'utf8');
    return { tmpDir, userDataDir, htmlPath, pdfPath };
}

function cleanupDir(tmpDir) {
    if (!tmpDir) return;
    try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
        // ignore — stale cleanup will retry later
    }
}

async function cleanupStaleWorkDirs() {
    const tmpRoot = os.tmpdir();
    let entries = [];

    try {
        entries = await fs.promises.readdir(tmpRoot);
    } catch {
        return;
    }

    const cutoff = Date.now() - STALE_TMP_MAX_AGE_MS;

    await Promise.all(entries.map(async (entry) => {
        if (!entry.startsWith('lendigo-pdf-')) return;

        const dirPath = path.join(tmpRoot, entry);
        try {
            const stats = await fs.promises.stat(dirPath);
            if (!stats.isDirectory()) return;
            if (stats.mtimeMs < cutoff) {
                cleanupDir(dirPath);
            }
        } catch {
            // ignore
        }
    }));
}

function scheduleStaleCleanup() {
    const now = Date.now();
    if (now - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
    lastCleanupAt = now;
    setImmediate(() => {
        cleanupStaleWorkDirs().catch(() => {});
    });
}

function pdfCacheKey(htmlContent, options) {
    return crypto.createHash('sha256')
        .update(String(htmlContent || ''))
        .update(JSON.stringify(options))
        .digest('hex');
}

function pdfCacheGet(key) {
    const entry = pdfCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > PDF_CACHE_TTL_MS) {
        pdfCache.delete(key);
        return null;
    }
    pdfCache.delete(key);
    pdfCache.set(key, entry);
    return entry.buffer;
}

function pdfCacheSet(key, buffer) {
    if (!buffer || !buffer.length) return;
    if (pdfCache.has(key)) pdfCache.delete(key);
    pdfCache.set(key, { buffer, ts: Date.now() });
    while (pdfCache.size > PDF_CACHE_MAX) {
        const oldest = pdfCache.keys().next().value;
        pdfCache.delete(oldest);
    }
}

async function generatePdfViaChromeCliAsync(
    htmlContent,
    chromePath,
    { keepLogo = true, pageMargins = DEFAULT_PAGE_MARGINS } = {}
) {
    const preparedHtml = sanitizeHtmlForPdf(htmlContent, { keepLogo, pageMargins });
    const { tmpDir, userDataDir, htmlPath, pdfPath } = writeHtmlBundle(preparedHtml);
    const args = getChromeCliArgs(pdfPath, htmlPath, userDataDir);

    try {
        try {
            await execFileAsync(chromePath, args, {
                timeout: CLI_TIMEOUT_MS,
                maxBuffer: 8 * 1024 * 1024,
            });
        } catch (error) {
            const pdfBuffer = readPdfOutput(pdfPath);
            if (pdfBuffer) {
                console.warn(
                    `[PdfService] Chrome exited with warnings but PDF was created (${pdfBuffer.length} bytes)`
                );
                return pdfBuffer;
            }
            throw error;
        }

        const pdfBuffer = readPdfOutput(pdfPath);
        if (!pdfBuffer) {
            throw new Error('Chrome CLI did not produce a PDF file');
        }
        return pdfBuffer;
    } finally {
        cleanupDir(tmpDir);
    }
}

async function mergePdfBuffers(buffers) {
    const merged = await PDFDocument.create();

    for (const buffer of buffers) {
        const doc = await PDFDocument.load(buffer);
        const pages = await merged.copyPages(doc, doc.getPageIndices());
        pages.forEach((page) => merged.addPage(page));
    }

    return Buffer.from(await merged.save());
}

async function generatePdfViaChromeCli(htmlContent, chromePath, { pageMargins = DEFAULT_PAGE_MARGINS } = {}) {
    const pages = splitHtmlIntoPages(htmlContent);

    if (pages.length === 1) {
        console.log(`[PdfService] Chrome CLI single page (${Buffer.byteLength(pages[0])} bytes HTML)`);
        const pdfBuffer = await generatePdfViaChromeCliAsync(pages[0], chromePath, { pageMargins });
        console.log(`[PdfService] Chrome CLI OK — ${pdfBuffer.length} bytes`);
        return pdfBuffer;
    }

    console.log(`[PdfService] Chrome CLI split render — ${pages.length} pages`);
    const pdfBuffers = await Promise.all(pages.map(async (pageHtml, index) => {
        const keepLogo = index === 0;
        console.log(`[PdfService] Page ${index + 1}/${pages.length} (${Buffer.byteLength(pageHtml)} bytes HTML)`);
        try {
            return await generatePdfViaChromeCliAsync(pageHtml, chromePath, { keepLogo, pageMargins });
        } catch (error) {
            if (keepLogo) {
                console.warn(`[PdfService] Page ${index + 1} with logo failed, retrying without logo`);
                return generatePdfViaChromeCliAsync(pageHtml, chromePath, { keepLogo: false, pageMargins });
            }
            throw error;
        }
    }));

    const merged = await mergePdfBuffers(pdfBuffers);
    console.log(`[PdfService] Chrome CLI OK — ${merged.length} bytes (${pages.length} pages merged)`);
    return merged;
}

async function getSharedBrowser(executablePath) {
    if (sharedBrowserPromise && sharedBrowserExecutable === executablePath) {
        try {
            const browser = await sharedBrowserPromise;
            if (browser && browser.isConnected()) return browser;
        } catch {
            sharedBrowserPromise = null;
        }
    }

    sharedBrowserExecutable = executablePath;
    sharedBrowserPromise = puppeteer.launch({
        headless: true,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--disable-background-networking',
            '--disable-sync',
        ],
        executablePath,
    }).catch((err) => {
        sharedBrowserPromise = null;
        sharedBrowserExecutable = null;
        throw err;
    });

    return sharedBrowserPromise;
}

async function generatePdfViaPuppeteer(htmlContent, executablePath, { pageMargins = DEFAULT_PAGE_MARGINS } = {}) {
    const preparedHtml = sanitizeHtmlForPdf(htmlContent, { pageMargins });
    const browser = await getSharedBrowser(executablePath);
    let page = null;

    console.log(`[PdfService] Puppeteer (${path.basename(executablePath || 'bundled')})`);

    try {
        page = await browser.newPage();
        await page.setContent(preparedHtml, {
            waitUntil: 'domcontentloaded',
            timeout: 30000,
        });

        const pdfBuffer = await page.pdf({
            format: 'A4',
            printBackground: true,
            tagged: false,
            margin: pageMargins,
            timeout: 60000,
        });

        return Buffer.from(pdfBuffer);
    } catch (error) {
        if (browser && !browser.isConnected()) {
            sharedBrowserPromise = null;
            sharedBrowserExecutable = null;
        }
        throw error;
    } finally {
        if (page) {
            await page.close().catch(() => {});
        }
    }
}

async function renderPdfFromHtml(htmlContent, options = {}) {
    const systemChrome = findSystemChrome();
    const puppeteerChrome = resolveChromeForPuppeteer();

    if (!systemChrome && !puppeteerChrome) {
        throw new Error('No compatible Chrome found. Run: npm run puppeteer:install');
    }

    if (process.env.DEBUG_PDF === '1') {
        const debugHtml = sanitizeHtmlForPdf(htmlContent, options);
        fs.writeFileSync('/tmp/immediatesalary-pdf-debug.html', debugHtml, 'utf8');
        console.log('[PdfService] Debug HTML written to /tmp/lendigo-pdf-debug.html');
    }

    const errors = [];

    if (os.platform() === 'linux') {
        try {
            return await generatePdfViaChromeCli(htmlContent, systemChrome || puppeteerChrome, options);
        } catch (error) {
            errors.push(error);
            console.error('[PdfService] Chrome CLI failed:', error.message);
        }
    }

    if (puppeteerChrome) {
        try {
            return await generatePdfViaPuppeteer(htmlContent, puppeteerChrome, options);
        } catch (error) {
            errors.push(error);
            console.error('[PdfService] Puppeteer failed:', error.message);
        }
    }

    const lastError = errors[errors.length - 1];
    console.error('[PdfService] PDF generation failed after all attempts:', lastError);
    throw lastError;
}

exports.generatePdfFromHtml = async (htmlContent, { pageMargins = DEFAULT_PAGE_MARGINS } = {}) => {
    scheduleStaleCleanup();

    const options = { pageMargins: normalizePageMargins(pageMargins) };
    const cacheKey = pdfCacheKey(htmlContent, options);
    const cached = pdfCacheGet(cacheKey);
    if (cached) {
        console.log(`[PdfService] Cache hit — ${cached.length} bytes`);
        return Buffer.from(cached);
    }

    const pdfBuffer = await renderPdfFromHtml(htmlContent, options);
    pdfCacheSet(cacheKey, pdfBuffer);
    return pdfBuffer;
};

async function closeBrowser() {
    const pending = sharedBrowserPromise;
    sharedBrowserPromise = null;
    sharedBrowserExecutable = null;
    if (pending) {
        try {
            const browser = await pending;
            await browser.close();
        } catch {
            // ignore
        }
    }
    await cleanupStaleWorkDirs().catch(() => {});
}

process.once('SIGINT', () => { closeBrowser().finally(() => process.exit(0)); });
process.once('SIGTERM', () => { closeBrowser().finally(() => process.exit(0)); });

exports.closeBrowser = closeBrowser;
exports.sanitizeHtmlForPdf = sanitizeHtmlForPdf;
