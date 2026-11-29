jest.mock('../services/infra/pdfService', () => ({
    generatePdfFromHtml: jest.fn(),
}));

const { PDFDocument, PDFName } = require('pdf-lib');
const { generatePdfFromHtml } = require('../services/infra/pdfService');
const { generateLegalNoticePdf } = require('../templates/legalNoticePdf');

const sampleNotice = {
    asOfDate: '2026-11-16',
    borrower: {
        name: 'Asha Sharma',
        email: 'asha@example.test',
        address: '12 Main Road, Pune',
    },
    loan: {
        applicationNumber: 'LN-100',
        accountNumber: 'LAN-100',
        oldestOverdueDate: '2026-11-01',
        daysOverdue: 15,
        principalOutstanding: 1000,
        chargesOutstanding: 100,
        totalOutstanding: 1100,
    },
};

describe('legal notice PDF branding', () => {
    test('places the letterhead and footer on every page and reserves their space', async () => {
        const bodyPdf = await PDFDocument.create();
        bodyPdf.addPage();
        bodyPdf.addPage();
        generatePdfFromHtml.mockResolvedValue(Buffer.from(await bodyPdf.save()));

        const result = await generateLegalNoticePdf(sampleNotice);
        const pdf = await PDFDocument.load(result);
        const imageCounts = pdf.getPages().map((page) => {
            const xObjects = page.node.Resources().get(PDFName.of('XObject'));
            return xObjects ? xObjects.keys().length : 0;
        });

        expect(imageCounts).toEqual([2, 2]);
        expect(generatePdfFromHtml).toHaveBeenCalledWith(
            expect.stringContaining('DEMAND CUM LEGAL NOTICE'),
            { pageMargins: { top: '41mm', right: '12mm', bottom: '28mm', left: '12mm' } }
        );
    });
});
