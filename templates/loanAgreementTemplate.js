const { getLogoHtml } = require('./logoAsset');

const getLoanAgreementBody = (data) => {
    return `
    <div class="watermark">IMMEDIATE SALARY</div>

    <!-- Header -->
    <div class="border-b-2 border-zinc-800 pb-4 mb-6 flex justify-between items-start avoid-break">
        <div class="flex flex-col">
            ${getLogoHtml()}
            <h1 class="text-lg font-bold uppercase tracking-wider text-zinc-900 mt-2">INSTANT PERSONAL LOAN AGREEMENT</h1>
        </div>
        <div class="text-right text-[10px] text-zinc-600 leading-tight">
            <p class="font-bold text-zinc-900 text-sm mb-1">Immediate Salary</p>
            <p class="text-[9px] text-zinc-500 mb-1">Under the umbrella of Lendigo Microcare</p>
            <p>CIN: U85300UP2020NPL139208</p>
            <p>Regd. Office: Property No.38(PART), SAINIK NAGAR, NAGLA ALBATIYA, Agra, Agra, Agra, Uttar Pradesh, India, 282010.</p>
            <p>Web: immediatesalary.com</p>
            <p class="mt-1 font-bold">Date: ${data.sanctionDate}</p>
        </div>
    </div>

    <!-- Content -->
    <div class="space-y-6 text-xs leading-relaxed">
        
        <div class="avoid-break">
            <p class="text-justify italic text-zinc-700">This Instant Personal Loan Agreement ("Agreement") is executed electronically on the date of acceptance by the Borrower as mentioned above.</p>
        </div>

        <div class="avoid-break border-t border-zinc-100 pt-4">
            <h3 class="section-heading">Parties to the Agreement</h3>
            <div class="grid grid-cols-1 gap-4 mt-2">
                <div class="bg-zinc-50 p-3 rounded-sm border border-zinc-200">
                    <p class="font-bold text-zinc-900 uppercase text-[10px] mb-1">Lender</p>
                    <p class="font-semibold text-zinc-800">Lendigo Microcare</p>
                    <p class="text-[10px] text-zinc-600">Operating the Immediate Salary brand, a lending entity engaged in providing short-term personal loans in India, having its registered office at Property No.38(PART), SAINIK NAGAR, NAGLA ALBATIYA, Agra, Agra, Agra, Uttar Pradesh, India, 282010 ("Lender / We / Us"). Under the umbrella of Lendigo Microcare.</p>
                </div>
                <div class="bg-zinc-50 p-3 rounded-sm border border-zinc-200 mt-3">
                    <p class="font-bold text-zinc-900 uppercase text-[10px] mb-1">Borrower</p>
                    <p class="font-semibold text-zinc-800">${data.applicantName}</p>
                    <p class="text-[10px] text-zinc-600">Resident of ${data.address || 'N/A'} ("Borrower / You").</p>
                </div>
            </div>
            <p class="mt-3 text-[10px] text-zinc-500 italic">The Lender and the Borrower are hereinafter individually referred to as a "Party" and collectively as the "Parties".</p>
        </div>

        <div class="avoid-break">
            <h3 class="section-heading">1. Loan Particulars</h3>
            <div class="mt-2 overflow-hidden border border-zinc-200 rounded-sm">
                <table class="simple-table">
                    <tbody>
                        <tr>
                            <td class="w-1/2 bg-zinc-50 font-semibold">Loan Amount Approved</td>
                            <td class="font-bold text-zinc-900">Rs ${data.loanAmount}</td>
                        </tr>
                        ${data.loanAccountNumber ? `<tr>
                            <td class="bg-zinc-50 font-semibold">Loan Account Number</td>
                            <td class="font-bold font-mono text-zinc-900">${data.loanAccountNumber}</td>
                        </tr>` : (data.leadId ? `<tr>
                            <td class="bg-zinc-50 font-semibold">Lead ID</td>
                            <td class="font-mono text-zinc-900">${data.leadId}</td>
                        </tr>` : '')}
                        <tr>
                            <td class="bg-zinc-50 font-semibold">Daily Interest Rate</td>
                            <td>${Number(data.dailyInterestRate)}% per day</td>
                        </tr>
                        <tr>
                            <td class="bg-zinc-50 font-semibold">Loan Tenure</td>
                            <td>${data.tenureDays} Days</td>
                        </tr>
                        <tr>
                            <td class="bg-zinc-50 font-semibold">Repayment Date</td>
                            <td class="font-bold">${data.repaymentDate}</td>
                        </tr>
                        <tr>
                            <td class="bg-zinc-50 font-semibold">Total Repayment Amount</td>
                            <td class="font-bold text-blue-900">Rs ${data.totalRepayment}</td>
                        </tr>
                    </tbody>
                </table>
            </div>
            <p class="mt-2 text-[10px] text-zinc-600">The processing fee, penal charges, and other specific terms are as detailed in the Sanction Letter / Key Facts Statement (KFS) which forms an integral part of this agreement.</p>
        </div>

        <div class="avoid-break">
            <h3 class="section-heading">2. Acceptance & Electronic Execution</h3>
            <ol class="list-decimal pl-5 space-y-2 mt-2">
                <li>The Borrower confirms having read, understood, and accepted the terms and conditions of this Agreement and the associated KFS before availing the Loan.</li>
                <li>By clicking on the "eSign" or "Accept" button on the digital platform, the Borrower is deemed to have electronically signed and executed this Agreement.</li>
                <li>The Borrower acknowledges that the digital records of the Lender shall be conclusive evidence of the execution of this Agreement.</li>
            </ol>
        </div>

        <div class="avoid-break">
            <h3 class="section-heading">3. Disbursement & Repayment</h3>
            <ol class="list-decimal pl-5 space-y-2 mt-2">
                <li><strong>Disbursement:</strong> The Loan amount shall be disbursed directly to the Borrower's designated bank account after deduction of applicable processing fees and other charges as mentioned in the KFS.</li>
                <li><strong>Repayment:</strong> The Borrower unconditionally agrees to repay the total repayment amount (Principal + Interest) of <strong>Rs ${data.totalRepayment}</strong> on or before the due date of <strong>${data.repaymentDate}</strong>.</li>
                <li><strong>Default:</strong> Any delay in repayment shall attract penal interest and late payment charges as specified in the KFS. Timely repayment is critical to maintaining a healthy credit profile.</li>
            </ol>
        </div>

        <div class="avoid-break">
            <h3 class="section-heading">4. General Covenants</h3>
            <ul class="list-disc pl-5 space-y-2 mt-2">
                <li>The Borrower represents that the Loan shall be used strictly for legitimate purposes and not for any prohibited or speculative activities.</li>
                <li>The Borrower authorizes the Lender to share loan-related information with Credit Information Companies (CICs), regulators, and service providers.</li>
                <li><strong>Verification &amp; Credit Bureau Consent:</strong> By applying through the Lender's portal and authenticating through SMS/WhatsApp/Email OTP, the Borrower authorizes the Lender and its authorized partners to obtain credit bureau reports and conduct necessary KYC, document, employment, salary, banking and reference verification for loan processing, monitoring and servicing, subject to applicable laws.</li>
                <li><strong>Reference Contact in Default:</strong> In case of repayment default, the Borrower authorizes the Lender to contact the references provided by the Borrower, including friends/family, solely for establishing contact and facilitating repayment, subject to applicable laws and regulatory guidelines.</li>
                <li>The Lender reserves the absolute right to assign, transfer, or securitize the Loan and outstanding dues to any third party at its sole discretion.</li>
                <li>This Agreement is governed by the laws of India. Any disputes arising out of this Agreement shall be subject to the exclusive jurisdiction of the courts/arbitration in New Delhi.</li>
                <li><strong>Grievance Redressal:</strong> Mrs. Payal | Official No.: +91 78274 86530 | Email: Support@immediatesalary.com</li>
            </ul>
        </div>

        <div class="avoid-break">
            <h3 class="section-heading">5. Borrower Representations</h3>
            <p>The Borrower hereby confirms that he/she has carefully read, fully understood and voluntarily accepted all the Terms and Conditions governing the loan facility, including the applicable charges, repayment obligations and other contractual provisions. The Borrower acknowledges that the consent and acceptance have been provided voluntarily, with full knowledge of the terms.</p>
        </div>

    </div>

    <!-- Signatures -->
    <div class="mt-12 pt-6 flex justify-between items-end avoid-break border-t border-zinc-200">
        <div class="text-left relative">
            <p class="font-bold text-zinc-900 text-sm mb-1">For Lendigo Microcare</p>
            <p class="text-[9px] text-zinc-500 mb-4">Operating as Immediate Salary</p>
            <div class="h-16 w-32 mb-2">
                <!-- Placeholder for digital stamp/signature -->
            </div>
            <p class="font-bold text-zinc-800 text-xs">Authorized Signatory</p>
            <p class="text-[10px] text-zinc-500 mt-1">System Generated Document</p>
        </div>
        
        <div class="text-right">
            <p class="font-bold text-zinc-900 text-sm mb-4">BORROWER</p>
            <div class="h-16 w-32 mb-2 border-b border-zinc-300 flex items-center justify-center">
                <span class="text-[10px] text-zinc-400 italic font-normal">Digitally Signed</span>
            </div>
            <p class="text-xs font-bold text-zinc-800 uppercase">${data.applicantName}</p>
            <p class="text-[8px] text-zinc-500 mt-1">IP Address: ${data.ipAddress || 'Recorded'}</p>
            <p class="text-[8px] text-zinc-500">Timestamp: ${new Date().toLocaleString()}</p>
        </div>
    </div>
    `;
};

const getLoanAgreementTemplate = (data) => {
    return `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Loan Agreement</title>
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
        
        body { 
            font-family: 'Inter', sans-serif; 
            -webkit-print-color-adjust: exact; 
            print-color-adjust: exact;
            margin: 0 auto;
            padding: 20px;
            max-width: 210mm;
            background-color: white;
            color: #18181b;
        }

        .font-bold { font-weight: 700; }
        .font-semibold { font-weight: 600; }
        .font-normal { font-weight: 400; }
        .uppercase { text-transform: uppercase; }
        .tracking-wider { letter-spacing: 0.05em; }
        .text-lg { font-size: 1.125rem; line-height: 1.75rem; }
        .text-base { font-size: 1rem; line-height: 1.5rem; }
        .text-sm { font-size: 0.875rem; line-height: 1.25rem; }
        .text-xs { font-size: 0.75rem; line-height: 1rem; }
        .text-10px { font-size: 10px; }
        .text-8px { font-size: 8px; }
        .leading-tight { line-height: 1.25; }
        .leading-relaxed { line-height: 1.625; }
        .text-right { text-align: right; }
        .text-center { text-align: center; }
        .text-justify { text-align: justify; }
        .text-zinc-900 { color: #18181b; }
        .text-zinc-800 { color: #27272a; }
        .text-zinc-700 { color: #3f3f46; }
        .text-zinc-600 { color: #52525b; }
        .text-zinc-500 { color: #71717a; }
        .text-zinc-400 { color: #a1a1aa; }
        .text-blue-900 { color: #1e3a8a; }
        .bg-zinc-50 { background-color: #fafafa; }
        .bg-zinc-100 { background-color: #f4f4f5; }
        
        .flex { display: flex; }
        .flex-col { flex-direction: column; }
        .justify-between { justify-content: space-between; }
        .items-start { align-items: flex-start; }
        .items-end { align-items: flex-end; }
        .items-center { align-items: center; }
        .justify-center { justify-content: center; }
        .self-start { align-self: flex-start; }
        
        .border-b-2 { border-bottom-width: 2px; border-bottom-style: solid; }
        .border-b { border-bottom-width: 1px; border-bottom-style: solid; }
        .border-t { border-top-width: 1px; border-top-style: solid; }
        .border { border: 1px solid #e4e4e7; }
        .border-zinc-800 { border-color: #27272a; }
        .border-zinc-300 { border-color: #d4d4d8; }
        .border-zinc-200 { border-color: #e4e4e7; }
        .border-zinc-100 { border-color: #f4f4f5; }
        
        .p-3 { padding: 0.75rem; }
        .pb-4 { padding-bottom: 1rem; }
        .pt-4 { padding-top: 1rem; }
        .pt-6 { padding-top: 1.5rem; }
        .mb-1 { margin-bottom: 0.25rem; }
        .mb-2 { margin-bottom: 0.5rem; }
        .mb-4 { margin-bottom: 1rem; }
        .mb-6 { margin-bottom: 1.5rem; }
        .mt-1 { margin-top: 0.25rem; }
        .mt-2 { margin-top: 0.5rem; }
        .mt-3 { margin-top: 0.75rem; }
        .mt-4 { margin-top: 1rem; }
        .mt-12 { margin-top: 3rem; }
        
        .w-full { width: 100%; }
        .w-auto { width: auto; }
        .w-1/2 { width: 50%; }
        .w-32 { width: 8rem; }
        .h-12 { height: 3rem; }
        .h-16 { height: 4rem; }
        .object-contain { object-fit: contain; }
        .rounded-sm { border-radius: 0.125rem; }
        
        .italic { font-style: italic; }
        .list-decimal { list-style-type: decimal; }
        .list-disc { list-style-type: disc; }
        .pl-5 { padding-left: 1.25rem; }
        .space-y-2 > * + * { margin-top: 0.5rem; }
        .space-y-6 > * + * { margin-top: 1.5rem; }
        .avoid-break { break-inside: avoid; page-break-inside: avoid; }
        
        .watermark {
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%) rotate(-45deg);
            font-size: 8rem;
            font-weight: 900;
            color: rgba(0, 0, 0, 0.03);
            z-index: -1;
            pointer-events: none;
            white-space: nowrap;
        }

        .section-heading {
            font-size: 11px;
            font-weight: 700;
            text-transform: uppercase;
            color: #27272a;
            border-left: 3px solid #27272a;
            padding-left: 8px;
            margin-bottom: 8px;
            letter-spacing: 0.025em;
        }

        .simple-table {
            width: 100%;
            border-collapse: collapse;
        }
        .simple-table td {
            padding: 8px 12px;
            border-bottom: 1px solid #f4f4f5;
            font-size: 10px;
        }
        .simple-table tr:last-child td {
            border-bottom: none;
        }
        
        .footer {
            position: fixed;
            bottom: 0;
            left: 0;
            right: 0;
            text-align: center;
            font-size: 8px;
            color: #a1a1aa;
            padding: 10px;
            border-top: 1px solid #eee;
        }

        @page {
            margin: 10mm;
            size: A4 portrait;
        }
    </style>
</head>
<body>
    ${getLoanAgreementBody(data)}
    <!-- Footer -->
    <div class="footer">
        System Generated Loan Agreement | ${data.loanAccountNumber ? `Loan account: ${data.loanAccountNumber}` : (data.leadId ? `Lead ID: ${data.leadId}` : 'Verified Document')} | Verified Document
    </div>
</body>
</html>
    `;
};

module.exports = { getLoanAgreementTemplate, getLoanAgreementBody };
