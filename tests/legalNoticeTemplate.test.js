const { renderLegalDemandNotice } = require('../templates/legalDemandNoticeTemplate');

const sampleNotice = {
    asOfDate: '2026-11-16',
    borrower: {
        name: 'Asha & <script>alert(1)</script>',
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

describe('legal demand notice template', () => {
    test('renders borrower-specific account snapshot and amount', () => {
        const html = renderLegalDemandNotice(sampleNotice);
        expect(html).toContain('LAN-100');
        expect(html).toContain('12 Main Road, Pune');
        expect(html).toContain('₹1,100.00');
        expect(html).toContain('16 Nov 2026');
    });

    test('escapes customer-provided content and avoids the sample unsupported claims', () => {
        const html = renderLegalDemandNotice(sampleNotice);
        expect(html).toContain('Asha &amp; &lt;script&gt;alert(1)&lt;/script&gt;');
        expect(html).not.toContain('<script>alert(1)</script>');
        expect(html).not.toContain('failure to raise a dispute');
        expect(html).not.toContain('2% per day');
        expect(html).not.toContain('16200500005219');
    });
});
