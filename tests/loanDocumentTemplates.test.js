const { getSanctionLetterBody } = require('../templates/sanctionLetterTemplate');
const { getLoanAgreementBody } = require('../templates/loanAgreementTemplate');

const sampleData = {
    applicantName: 'Test Borrower',
    address: 'Test address',
    sanctionDate: '4 Dec 2026',
    repaymentDate: '14 Dec 2026',
    loanAmount: '1,000.00',
    dailyInterestRate: '1.000',
    tenureDays: 10,
    totalRepayment: '1,100.00',
};

describe('loan document templates', () => {
    test('renders updated sanction letter address, contact, rate, URL, and representations', () => {
        const html = getSanctionLetterBody(sampleData);

        expect(html).toContain('Property No.38(PART), SAINIK NAGAR, NAGLA ALBATIYA, Agra, Agra, Agra, Uttar Pradesh, India, 282010.');
        expect(html).toContain('Mrs. Payal');
        expect(html).toContain('Official No.: +91 78274 86530');
        expect(html).toContain('Support@immediatesalary.com');
        expect(html).toContain('Rate of Interest per Day');
        expect(html).toContain('>1%</td>');
        expect(html).toContain('made through <a href="https://immediatesalary.com');
        expect(html).toContain('>https://immediatesalary.com</a>');
        expect(html).toContain('full knowledge of the terms.');
        expect(html).not.toContain('Akme Business Centre');
        expect(html).not.toContain('Mr. Deepak Kumar');
        expect(html).not.toContain('1.000%');
    });

    test('renders updated loan agreement address, contact, rate, and representations', () => {
        const html = getLoanAgreementBody(sampleData);

        expect(html).toContain('Property No.38(PART), SAINIK NAGAR, NAGLA ALBATIYA, Agra, Agra, Agra, Uttar Pradesh, India, 282010');
        expect(html).toContain('Mrs. Payal');
        expect(html).toContain('Official No.: +91 78274 86530');
        expect(html).toContain('Support@immediatesalary.com');
        expect(html).toContain('>1% per day</td>');
        expect(html).toContain('full knowledge of the terms.');
        expect(html).not.toContain('Akme Business Centre');
        expect(html).not.toContain('Mr. Deepak Kumar');
        expect(html).not.toContain('1.000%');
    });
});
