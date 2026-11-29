/**
 * Settlement letter amounts — total from customer = part payments only (not + settlement).
 */
jest.mock('../config/database', () => ({
  query: jest.fn(),
  update: jest.fn(),
}));
jest.mock('../services/infra/pdfService', () => ({
  generatePdfFromHtml: jest.fn(),
}));
jest.mock('../services/infra/s3Service', () => ({
  uploadBuffer: jest.fn(),
}));
jest.mock('../services/notification/notificationService', () => ({
  sendSettlementLetterEmail: jest.fn(),
}));
jest.mock('../templates/settlementLetterTemplate', () => ({
  buildSettlementLetterHtml: jest.fn(() => '<html></html>'),
}));

const {
  buildSettlementLetterAmounts,
} = require('../modules/loan/services/closure/settlementLetterService');

describe('buildSettlementLetterAmounts — LAN000032 SOA case', () => {
  test('parts 12000 + settlement 8136 → collected from customer is 12000 only (not 20136)', () => {
    const amounts = buildSettlementLetterAmounts({
      originalDueNet: 8136,
      settlementCash: 8136,
      partPaidSum: 12000,
    });

    expect(amounts.originalDue).toBe(8136);
    expect(amounts.settlementCash).toBe(8136);
    expect(amounts.partPaidSum).toBe(12000);
    expect(amounts.totalCollected).toBe(8136);
    expect(amounts.collectedFromCustomer).toBe(12000);
    expect(amounts.lifetimeCollected).toBe(12000);
    expect(amounts.waiverAmount).toBe(0);
  });

  test('partial settlement waiver is against settlement outstanding only', () => {
    const amounts = buildSettlementLetterAmounts({
      originalDueNet: 8136,
      settlementCash: 5000,
      partPaidSum: 12000,
    });

    expect(amounts.originalDue).toBe(8136);
    expect(amounts.waiverAmount).toBe(3136);
    expect(amounts.collectedFromCustomer).toBe(12000);
  });

  test('no part payments → collected from customer is 0', () => {
    const amounts = buildSettlementLetterAmounts({
      originalDueNet: 10000,
      settlementCash: 10000,
      partPaidSum: 0,
    });

    expect(amounts.partPaidSum).toBe(0);
    expect(amounts.collectedFromCustomer).toBe(0);
    expect(amounts.waiverAmount).toBe(0);
  });
});
