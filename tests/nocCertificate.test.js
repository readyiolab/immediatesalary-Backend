const fs = require('fs');
const path = require('path');
const {
  buildNocNumber,
  buildNocTemplateData,
  NOC_DELAY_DAYS,
  buildNocUrl,
  loadNocLoanContext,
} = require('../modules/loan/services/closure/nocScheduleService');
const db = require('../config/database');
const { buildNocCertificateHtml } = require('../templates/nocCertificateTemplate');
const { NOC_SIGN_PATH, getNocSignDataUri } = require('../templates/nocSignAsset');

describe('NOC certificate PDF', () => {
  test('signature asset file exists on disk', () => {
    expect(fs.existsSync(NOC_SIGN_PATH)).toBe(true);
    expect(getNocSignDataUri().startsWith('data:image/png;base64,')).toBe(true);
  });

  test('buildNocNumber uses LAN and issue date', () => {
    const n = buildNocNumber(
      { loan_account_number: 'LAN000015', lead_id: 'LM000066', id: 99 },
      new Date('2026-09-18T10:00:00Z')
    );
    expect(n).toBe('NOC/LAN000015/20260918');
  });

  test('buildNocNumber falls back to lead id', () => {
    const n = buildNocNumber(
      { lead_id: 'LM000056', id: 57 },
      new Date('2026-09-18T10:00:00Z')
    );
    expect(n).toBe('NOC/LM000056/20260918');
  });

  test('template HTML includes title, NOC number, and declaration', () => {
    const data = buildNocTemplateData(
      {
        id: 57,
        lead_id: 'LM000056',
        loan_account_number: null,
        customer_code: 'CUS000058',
        full_name: 'Test Customer',
        approved_amount: 30000,
        closed_at: '2026-09-10',
        current_address: 'Sample Address',
        city: 'Firozabad',
        state: 'UP',
        pincode: '283203',
      },
      30000,
      { issuedAt: new Date('2026-09-18T10:00:00Z') }
    );

    const html = buildNocCertificateHtml(data);
    expect(html).toMatch(/NO OBJECTION CERTIFICATE/);
    expect(html).toContain(data.nocNumber);
    expect(html).toContain('LM000056');
    expect(html).not.toMatch(/Customer ID/);
    expect(html).toContain('Test Customer');
    expect(html).toMatch(/no dues outstanding/i);
    expect(html).toMatch(/Authorized Signatory/);
    expect(html).toMatch(/Lendigo Microcare/);
    expect(html).toMatch(/data:image\/png;base64,/);
  });

  test('PDF sanitize keeps the signature image and swaps only the header logo', () => {
    const { sanitizeHtmlForPdf } = require('../services/infra/pdfService');
    const { getLogoDataUriForPdf } = require('../templates/logoAsset');
    const data = buildNocTemplateData(
      { id: 57, lead_id: 'LM000056', full_name: 'Test Customer', approved_amount: 30000, closed_at: '2026-09-10' },
      30000,
      { issuedAt: new Date('2026-09-18T10:00:00Z') }
    );
    const html = sanitizeHtmlForPdf(buildNocCertificateHtml(data));
    const smallLogo = getLogoDataUriForPdf();

    expect(html).toContain(`src="${getNocSignDataUri()}" alt="Authorized Signatory"`);
    expect(html.split(`src="${smallLogo}"`).length - 1).toBe(1);
    expect(html).toMatch(/alt="Immediate Salary"/);
  });

  test('schedule helper still uses 3-day delay; placeholder URL retained', () => {
    expect(NOC_DELAY_DAYS).toBe(3);
    expect(buildNocUrl(42)).toContain('/docs/noc/42.pdf');
  });

  test('processScheduledNocs generates PDF instead of only setting placeholder URL', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../modules/loan/services/closure/nocScheduleService.js'),
      'utf8'
    );
    expect(src).toMatch(/generateAndStoreNocPdf/);
    expect(src).toMatch(/buildNocCertificateHtml/);
    expect(src).toMatch(/uploadBuffer/);
  });

  test('scheduled NOC processing batches paid-repayment totals before PDF generation', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../modules/loan/services/closure/nocScheduleService.js'),
      'utf8'
    );
    expect(src).toMatch(/GROUP BY loan_application_id/);
    expect(src).toMatch(/totalPaid: paidByLoan\.get/);
    expect(src).toMatch(/generateAndStoreNocPdf\(loan, options\)/);
  });

  test('manual NOC context loads loan and paid total in one database round trip', async () => {
    const loan = { id: 42, total_paid: '1234.50' };
    const query = jest.spyOn(db, 'query').mockResolvedValue(loan);

    try {
      const context = await loadNocLoanContext(42);

      expect(query).toHaveBeenCalledTimes(1);
      expect(query.mock.calls[0][0]).toMatch(/SELECT COALESCE\(SUM\(r\.amount\), 0\)/);
      expect(context).toEqual({ loan, totalPaid: 1234.5 });
    } finally {
      query.mockRestore();
    }
  });
});
