jest.mock('../config/database', () => ({
  query: jest.fn(),
  queryAll: jest.fn(),
  select: jest.fn(),
  update: jest.fn(),
}));
jest.mock('../services/notification/notificationService', () => ({
  sendLoanClosureEmail: jest.fn(),
}));
jest.mock('../services/infra/pdfService', () => ({
  generatePdfFromHtml: jest.fn(async () => Buffer.from('%PDF')),
}));
jest.mock('../services/infra/s3Service', () => ({
  uploadBuffer: jest.fn(async () => ({ url: 'https://s3.example/noc.pdf', key: 'documents/noc.pdf' })),
}));
jest.mock('../templates/nocCertificateTemplate', () => ({
  buildNocCertificateHtml: jest.fn(() => '<html>noc</html>'),
}));

const db = require('../config/database');
const { sumNocCollections, buildNocTemplateData } = require('../modules/loan/services/closure/nocScheduleService');

describe('NOC collection totals', () => {
  beforeEach(() => jest.clearAllMocks());

  test('sumNocCollections includes part payments plus residual prepay cash', async () => {
    db.query.mockResolvedValue({ part_paid: 10800 });
    db.queryAll.mockResolvedValue([
      {
        amount: 100,
        principal_component: 100,
        interest_component: 0,
        penalty_component: 0,
        payment_mode: 'upi',
      },
      {
        amount: 10000,
        principal_component: 0,
        interest_component: 0,
        penalty_component: 0,
        payment_mode: 'part_payment',
      },
    ]);

    await expect(sumNocCollections(55)).resolves.toBe(10900);
  });

  test('buildNocTemplateData formats total repaid from collections', () => {
    const data = buildNocTemplateData(
      {
        loan_account_number: 'IR000055',
        lead_id: 'LM000153',
        full_name: 'Rajib Banerjee',
        approved_amount: 10000,
        closed_at: '2026-11-20',
      },
      10900,
      { issuedAt: new Date('2026-11-20T10:00:00Z') }
    );

    expect(data.loanAmount).toBe('10,000.00');
    expect(data.totalRepaid).toBe('10,900.00');
  });
});
