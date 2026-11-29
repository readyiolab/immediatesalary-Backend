/**
 * Lightweight checks for document ZIP helpers and password-byte packing.
 * Run: node modules/document/services/documentZipService.selftest.js
 */
const assert = require('assert');
const { PassThrough } = require('stream');
const {
  recoverOriginalFileName,
  shouldStoreEntry,
  mapWithConcurrency,
} = require('./documentZipService');

function loadArchiver() {
  const mod = require('archiver');
  const archiver =
    typeof mod === 'function'
      ? mod
      : mod && typeof mod.default === 'function'
        ? mod.default
        : null;
  assert.strictEqual(typeof archiver, 'function', 'archiver must resolve to a factory function');
  return archiver;
}

async function testArchiverPreservesEncryptedPdfBytes() {
  const archiver = loadArchiver();
  // Minimal PDF with Encrypt dictionary marker (not a valid openable PDF — byte integrity check)
  const encryptedPdfBytes = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Encrypt 2 0 R /Type /Catalog >>\nendobj\n%%EOF\n',
    'utf8'
  );
  assert.ok(encryptedPdfBytes.includes(Buffer.from('/Encrypt')), 'fixture must contain Encrypt');

  const archive = archiver('zip', { zlib: { level: 1 } });
  const chunks = [];
  const out = new PassThrough();
  out.on('data', (c) => chunks.push(c));

  const done = new Promise((resolve, reject) => {
    out.on('finish', resolve);
    out.on('error', reject);
    archive.on('error', reject);
  });

  archive.pipe(out);
  archive.append(encryptedPdfBytes, {
    name: 'APP_documents/bank_statements/statement.pdf',
    store: shouldStoreEntry('statement.pdf', 'https://example.com/statement.pdf'),
  });
  await archive.finalize();
  await done;

  const zipBuffer = Buffer.concat(chunks);
  assert.ok(zipBuffer.length > encryptedPdfBytes.length, 'zip should contain payload');
  // STORE keeps PDF bytes verbatim — Encrypt marker must appear unchanged
  assert.ok(
    zipBuffer.includes(encryptedPdfBytes),
    'ZIP STORE must retain original PDF bytes verbatim (password protection intact)'
  );
}

async function testArchiverStoresJpegBytes() {
  const archiver = loadArchiver();
  const jpegMarker = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const archive = archiver('zip', { zlib: { level: 1 } });
  const chunks = [];
  const out = new PassThrough();
  out.on('data', (c) => chunks.push(c));

  const done = new Promise((resolve, reject) => {
    out.on('finish', resolve);
    out.on('error', reject);
    archive.on('error', reject);
  });

  assert.strictEqual(shouldStoreEntry('selfie.jpg', null), true);

  archive.pipe(out);
  archive.append(jpegMarker, {
    name: 'APP_documents/identity/selfie.jpg',
    store: shouldStoreEntry('selfie.jpg', 'https://cdn.example/selfie.jpg'),
  });
  await archive.finalize();
  await done;

  const zipBuffer = Buffer.concat(chunks);
  assert.ok(
    zipBuffer.includes(jpegMarker),
    'ZIP STORE must retain JPEG bytes verbatim'
  );
}

function testShouldStoreEntry() {
  assert.strictEqual(shouldStoreEntry('a.pdf', null), true);
  assert.strictEqual(shouldStoreEntry('photo.JPEG', null), true);
  assert.strictEqual(shouldStoreEntry('clip.mp4', null), true);
  assert.strictEqual(shouldStoreEntry('clip.webm', null), true);
  assert.strictEqual(shouldStoreEntry('doc.bin', 'https://x/file.png?v=1'), true);
  assert.strictEqual(shouldStoreEntry('notes.txt', 'https://x/notes.txt'), false);
  assert.strictEqual(shouldStoreEntry('data.csv', null), false);
}

async function testMapWithConcurrencyOrderAndLimit() {
  const started = [];
  const maxInFlight = { value: 0 };
  let inFlight = 0;

  const items = [1, 2, 3, 4, 5, 6, 7, 8];
  const results = await mapWithConcurrency(items, 3, async (n) => {
    started.push(n);
    inFlight += 1;
    maxInFlight.value = Math.max(maxInFlight.value, inFlight);
    await new Promise((r) => setTimeout(r, 20));
    inFlight -= 1;
    return n * 10;
  });

  assert.deepStrictEqual(results, [10, 20, 30, 40, 50, 60, 70, 80], 'results keep input order');
  assert.deepStrictEqual(started, [1, 2, 3, 4, 5, 6, 7, 8], 'workers pull in order');
  assert.ok(maxInFlight.value <= 3, `concurrency must be <= 3, got ${maxInFlight.value}`);
  assert.ok(maxInFlight.value >= 2, 'should run more than one task at a time');
}

async function run() {
  const s3Url =
    'https://bucket.s3.ap-south-1.amazonaws.com/lendigo-microcare/customers/1/bank-statements/HDFC_Stmt-a1b2c3d4-e5f6-7890-abcd-ef1234567890.pdf';
  assert.strictEqual(
    recoverOriginalFileName(s3Url, 'bank_statement_1', 'application/pdf'),
    'HDFC_Stmt.pdf'
  );
  assert.strictEqual(
    recoverOriginalFileName(
      'https://res.cloudinary.com/demo/raw/upload/v1/folder/MyBank.pdf',
      'bank_statement_1',
      'application/pdf'
    ),
    'MyBank.pdf'
  );
  assert.strictEqual(
    recoverOriginalFileName(null, 'selfie', 'image/jpeg'),
    'selfie.jpg'
  );

  testShouldStoreEntry();
  await testMapWithConcurrencyOrderAndLimit();
  await testArchiverPreservesEncryptedPdfBytes();
  await testArchiverStoresJpegBytes();
  console.log('documentZipService.selftest: OK');
  // Service import opens the MySQL pool — exit so the process does not hang
  process.exit(0);
}

run().catch((err) => {
  console.error('documentZipService.selftest: FAIL', err);
  process.exit(1);
});
