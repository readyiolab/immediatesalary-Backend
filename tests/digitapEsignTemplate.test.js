const {
  isEsignTemplateNotFound,
  esignDownloadUrlFromModel,
  isDigitapEsignComplete,
  webhookHasSignedSigner,
  readPreviousEsignDocId,
  resolveSigningUrl,
  pickESignUrlFromModel,
  readStoredSigningLink,
  buildStandaloneUrl,
} = require('../services/kyc/digitapEsignService');

describe('Digitap e-sign template errors', () => {
  test('detects Digitap enterprise template-not-found body', () => {
    expect(
      isEsignTemplateNotFound({
        code: '401',
        message: 'Given esign doc template not found for the enterprise. Please provide the valid template',
      })
    ).toBe(true);
  });

  test('ignores unrelated Digitap errors', () => {
    expect(isEsignTemplateNotFound({ code: '401', message: 'Invalid credentials' })).toBe(false);
  });
});

describe('Digitap e-sign completion detection', () => {
  test('reads the signed PDF from url, downloadUrl, or signedUrl', () => {
    expect(esignDownloadUrlFromModel({ url: 'https://files.example/a.pdf' })).toBe('https://files.example/a.pdf');
    expect(esignDownloadUrlFromModel({ downloadUrl: 'https://files.example/b.pdf' })).toBe('https://files.example/b.pdf');
    expect(esignDownloadUrlFromModel({ signedUrl: 'https://files.example/c.pdf' })).toBe('https://files.example/c.pdf');
  });

  test('treats signer status completed as signed', () => {
    const meta = {
      downloadUrl: 'https://files.example/signed.pdf',
      signers: [{ status: 'completed' }],
    };
    expect(isDigitapEsignComplete(meta)).toBe(true);
    expect(webhookHasSignedSigner(meta.signers)).toBe(true);
  });

  test('stays pending when the signer has not finished', () => {
    expect(isDigitapEsignComplete({
      downloadUrl: 'https://files.example/draft.pdf',
      signers: [{ state: 'pending' }],
    })).toBe(false);
    expect(webhookHasSignedSigner([{ status: 'pending' }])).toBe(false);
  });

  test('reads the doc replaced by regenerate', () => {
    expect(readPreviousEsignDocId(JSON.stringify({ previous_doc_id: 'DOC-OLD' }))).toBe('DOC-OLD');
    expect(readPreviousEsignDocId({ previousDocId: 'DOC-2' })).toBe('DOC-2');
  });
});

describe('Digitap eSignUrl preferred over homemade SDK URL', () => {
  test('pickESignUrlFromModel reads Digitap camelCase field', () => {
    expect(pickESignUrlFromModel({ eSignUrl: 'https://sdk.digitap.ai/sign?x=1' })).toBe(
      'https://sdk.digitap.ai/sign?x=1'
    );
    expect(pickESignUrlFromModel({ esignUrl: 'https://example/esign' })).toBe('https://example/esign');
  });

  test('resolveSigningUrl prefers Digitap eSignUrl', () => {
    const digitap = 'https://sdk.digitap.ai/e-sign/issued-by-digitap?token=abc';
    expect(resolveSigningUrl({ eSignUrl: digitap, docId: 'doc-1' })).toBe(digitap);
  });

  test('resolveSigningUrl falls back to standalone docId URL', () => {
    const fallback = resolveSigningUrl({ eSignUrl: null, docId: 'doc-fallback' });
    expect(fallback).toBe(buildStandaloneUrl('doc-fallback'));
    expect(fallback).toContain('docId=doc-fallback');
  });

  test('readStoredSigningLink reads persisted generate-esign trace', () => {
    expect(
      readStoredSigningLink(
        JSON.stringify({
          signingLink: 'https://sdk.digitap.ai/from-store',
          eSignUrl: 'https://sdk.digitap.ai/alt',
        })
      )
    ).toBe('https://sdk.digitap.ai/from-store');
  });
});
