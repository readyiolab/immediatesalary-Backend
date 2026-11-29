#!/usr/bin/env node
/**
 * Smoke-test Puppeteer PDF generation on the server.
 * Usage: node scripts/verify-pdf-health.js
 */
const path = require('path');
const { getCombinedLoanTemplate } = require('../templates/combinedLoanTemplate');
const { generatePdfFromHtml } = require('../services/infra/pdfService');

const sampleData = {
    applicantName: 'Health Check',
    address: 'Test Address',
    loanAmount: '14000',
    sanctionDate: '01/09/2026',
    processingFee: '1400',
    gstAmount: '252',
    verificationCharges: '0',
    platformFee: '1400',
    convenienceCharges: '0',
    totalFees: '1400',
    totalDeductible: '1652',
    netDisbursement: '12348',
    dailyInterestRate: '1.000',
    tenureDays: 30,
    totalRepayment: '18200',
    interestAmount: '4200',
    repaymentDate: '01/10/2026',
    applicationNumber: 'LM000000',
    websiteUrl: 'www.lendigomicrocare.com',
    ipAddress: '127.0.0.1',
};

async function main() {
    console.log('[verify-pdf] Generating sample loan PDF...');
    const html = getCombinedLoanTemplate(sampleData);
    const pdf = await generatePdfFromHtml(html);

    if (!pdf || pdf.slice(0, 4).toString() !== '%PDF') {
        console.error('[verify-pdf] FAILED — invalid PDF header');
        process.exit(1);
    }

    console.log(`[verify-pdf] OK — ${pdf.length} bytes`);
}

main().catch((err) => {
    console.error('[verify-pdf] FAILED —', err.message);
    process.exit(1);
});
