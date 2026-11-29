const { getLogoHtml } = require('./logoAsset');

const getSanctionLetterBody = (data) => {
    return `
    <div class="watermark">IMMEDIATE SALARY</div>

    <!-- Header -->
    <div class="border-b-2 border-zinc-800 pb-4 mb-6 flex justify-between items-start avoid-break">
        <div class="flex flex-col">
            ${getLogoHtml()}
            <h1 class="text-lg font-bold uppercase tracking-wider text-zinc-900 mt-2">KEY FACT SHEET CUM SANCTION LETTER</h1>
            ${data.productName ? `<p class="text-xs text-zinc-600 mt-1">Loan Product: <span class="font-semibold text-zinc-900">${data.productName}</span></p>` : ''}
        </div>
        <div class="text-right text-[10px] text-zinc-600 leading-tight">
            <p class="font-bold text-zinc-900 text-sm mb-1">Immediate Salary</p>
            <p class="text-[9px] text-zinc-500 mb-1">Under the umbrella of Lendigo Microcare</p>
            <p>CIN: U85300UP2020NPL139208</p>
            <p>Regd. Office: Akme Business Centre (ABC), 4-5 Subcity Centre, Savina Circle, Opp. Krishi Upaz Mandi, Udaipur, Rajasthan – 313002</p>
            <p>Web: immediatesalary.com</p>
            <p class="mt-1 font-bold">Date: ${data.sanctionDate}</p>
        </div>
    </div>

    <!-- Content -->
    <div class="space-y-4 text-xs leading-relaxed">
        
        <div class="avoid-break">
            <p class="font-bold mb-1">Applicant : ${data.applicantName}</p>
            ${data.loanAccountNumber
              ? `<p class="mb-1 text-zinc-700">Loan account number: <span class="font-mono font-semibold">${data.loanAccountNumber}</span></p>`
              : (data.leadId
                ? `<p class="mb-1 text-zinc-700">Lead ID: <span class="font-mono font-semibold">${data.leadId}</span></p>`
                : '')}
            <p class="mb-2 text-zinc-600">${data.address || ''}</p>
            
            <p class="font-bold mt-2">Name of the Regulated entity: Lendigo Microcare (operating the Immediate Salary brand)</p>

            <p class="mt-4">Thank you for your Loan Application made through <a href="https://immediatesalary.com" class="text-blue-600 underline">immediatesalary.com</a></p>

            <ol class="list-decimal pl-5 space-y-2 mt-2 text-justify">
                <li>We are pleased to sanction you a loan for <strong>Rs ${data.loanAmount}</strong> Loan Amount Approved on <strong>${data.sanctionDate}</strong></li>
                <li>Please note that this sanction letter is issued in response to your loan application and based on the information you have provided in your application.</li>
                <li>The Processing fees as charged is mentioned in the Key Fact Statement) will be deducted from your loan amount.</li>
                <li>You are under no obligation to accept the sanctioned loan. If you do not accept the sanction letter and the enclosed agreement your loan application will be considered withdrawn and you will not be liable to pay any processing fees.</li>
                <li>If you wish to accept the sanction letter please go through the enclosed Loan agreement and confirm your acceptance of the agreement and the Terms of Sanction.</li>
                <li>The loan will be disbursed to your designated bank account after confirmation of your acceptance of this sanction letter.</li>
                <li>Please reply to this mail as acceptance of the terms and conditions of the loan Sanction Letter</li>
            </ol>
        </div>

        <!-- KFS Table -->
        <div class="mt-6 avoid-break">
            <div class="bg-zinc-800 text-white px-3 py-1.5 text-xs font-bold uppercase tracking-wide mb-1">Key Fact Statement</div>
            <table>
                <thead>
                    <tr>
                        <th class="w-12 text-center">Sr.No.</th>
                        <th>Parameter</th>
                        <th class="w-1/3 text-right">Details</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td class="text-center">1.</td>
                        <td>Loan amount (amount approved/to be approved to the borrower) (in Rupees)</td>
                        <td class="text-right font-bold">${data.loanAmount}</td>
                    </tr>
                    <tr>
                        <td class="text-center">2.</td>
                        <td colspan="2" class="font-bold bg-zinc-50">Total Fee to be charged for approval</td>
                    </tr>
                    <tr>
                        <td class="text-center"></td>
                        <td>(a) Platform Fee / PF (in Rupees)</td>
                        <td class="text-right">${data.totalFees || data.processingFee || data.platformFee || '0'}</td>
                    </tr>
                    <tr>
                        <td class="text-center"></td>
                        <td>(b) GST @ 18% on (a)</td>
                        <td class="text-right">${data.gstAmount || '0'}</td>
                    </tr>
                     <tr>
                        <td class="text-center"></td>
                        <td>(c) Total deductible (a+b)</td>
                        <td class="text-right font-bold">${data.totalDeductible || '0'}</td>
                    </tr>
                    <tr class="bg-green-50">
                        <td class="text-center font-bold">3</td>
                        <td class="font-bold text-green-900">Net disbursed amount ((i)-(ii)) (in Rupees)</td>
                        <td class="text-right font-bold text-green-900 text-base">${data.netDisbursement}</td>
                    </tr>
                    <tr>
                        <td class="text-center font-bold">4</td>
                        <td colspan="2" class="font-bold bg-zinc-50">Interest Calculation</td>
                    </tr>
                    <tr>
                        <td class="text-center"></td>
                        <td>(a) Rate of Interest per Day</td>
                        <td class="text-right">${data.dailyInterestRate}%</td>
                    </tr>
                     <tr>
                        <td class="text-center"></td>
                        <td>(b) Tenor of the Loan (in days)</td>
                        <td class="text-right">${data.tenureDays}</td>
                    </tr>
                    <tr>
                        <td class="text-center"></td>
                        <td>(c) Total interest charge during the entire tenor of the loan (in Rupees)</td>
                        <td class="text-right font-bold">${data.interestAmount || '0'}</td>
                    </tr>
                    <tr class="bg-blue-50">
                        <td class="text-center font-bold">5</td>
                        <td class="font-bold text-blue-900">Total amount to be paid by the borrower (sum of (i), (ii) and (iii)) (in Rupees)</td>
                        <td class="text-right font-bold text-blue-900 text-base">${data.totalRepayment}</td>
                    </tr>
                    <tr>
                        <td class="text-center font-bold">6</td>
                        <td>Repayment Date</td>
                        <td class="text-right font-bold">${data.repaymentDate}</td>
                    </tr>
                    <tr>
                        <td class="text-center font-bold">7</td>
                        <td>Repayment frequency by the borrower</td>
                        <td class="text-right">One time</td>
                    </tr>
                     <tr>
                        <td class="text-center font-bold">8</td>
                        <td>Number of instalments of repayment</td>
                        <td class="text-right">1</td>
                    </tr>
                     <tr>
                        <td class="text-center font-bold">9</td>
                        <td>Amount of each instalment of repayment (in Rupees)</td>
                        <td class="text-right font-bold">${data.totalRepayment}</td>
                    </tr>
                     <tr>
                        <td class="text-center font-bold">10</td>
                        <td>Rate of annualized penal charges in case of delayed payments (if any)</td>
                        <td class="text-right">NA</td>
                    </tr>
                     <tr>
                        <td class="text-center font-bold">11</td>
                        <td>Rate of annualized other penal charges (if any)</td>
                        <td class="text-right">NA</td>
                    </tr>
                     <tr>
                        <td class="text-center font-bold">12</td>
                        <td>Cooling off/look-up period (no prepayment penalty)</td>
                        <td class="text-right">3 Days</td>
                    </tr>
                     <tr>
                        <td class="text-center font-bold">13</td>
                        <td>Details of LSP acting as recovery agent</td>
                        <td class="text-right">NA</td>
                    </tr>
                     <tr>
                        <td class="text-center font-bold">14</td>
                        <td>
                            Grievance Redressal Officer (Nodal)<br/>
                            <span class="font-normal text-[10px] text-zinc-500">For FinTech/ digital lending related complaints</span>
                        </td>
                        <td class="text-right">
                            <strong>Mr. Deepak Kumar</strong><br/>
                            Official No.: 9116013916<br/>
                            Email: deepak.kumar@aarshfincon.com<br/>
                            (Regd. Office, Udaipur, Rajasthan)
                        </td>
                    </tr>

                </tbody>
            </table>
        </div>

        <div class="mt-4 text-justify text-[10px] text-zinc-600 avoid-break">
            <p>I/We "Borrower" authorizes us sharing of loan-related information with service providers, credit bureaus, and regulators. The loan terms apply from disbursement until full repayment. Timely repayment is the Borrower's responsibility and is essential. Prepayment is allowed without charges. Disbursement will be made to the designated bank account upon acceptance and subject to post-approval verification.</p>
        </div>


        <!-- Terms and Conditions -->
        <div class="text-[10px] space-y-2 avoid-break mt-6 pt-4 border-t border-zinc-200">
            <h3 class="font-bold border-b border-zinc-300 pb-1 uppercase text-zinc-700">TERMS AND CONDITIONS</h3>
            <p>The Borrower confirms to have read and understood these Terms of Agreement before accepting a personal loan ("Loan") offer with us. By clicking on the "eSign" button, the Borrower shall be deemed to have electronically accepted these Terms of Agreement.</p>
            <p class="mt-1">To the extent of any inconsistency, these Terms of Agreement shall prevail.</p>
            <ol class="list-decimal pl-5 space-y-1 text-zinc-600 text-justify">
                <li>The Loan shall carry a fixed rate of interest specified at the time of applying for the loan.</li>
                <li>The Loan amount shall be disbursed, after debiting processing fees, in Borrower’s account only with the Bank on accepting the Personal Loan Terms of Agreement.</li>
                <li>The repayment amount shall consist of principal and interest components. The Borrower confirms to repay the repayment amount on the specified repayment date.</li>
                <li>If repayment is not done by the specified date, the Borrower will be liable for penal interest.</li>
                <li>If any repayment cheque is not honored, the Borrower will be liable for dishonor charges and penal interest.</li>
                <li>The Borrower agrees to pay the processing fee, payment dishonor charges, etc.</li>
                <li>Any overdue payment incurs interest at the penal interest rate (which is higher than the usual interest rate). We may change the interest rate if required by the statutory/regulatory authority.</li>
                <li>The Borrower agrees that fees and charges specified may be revised from time to time and binding on the Borrower.</li>
                <li>The Borrower agrees to pay applicable Goods and Service Tax.</li>
            </ol>
        </div>
        
        <!-- Borrower Representations -->
        <div class="text-[10px] space-y-2 avoid-break mt-4">
             <h3 class="font-bold border-b border-zinc-300 pb-1 uppercase text-zinc-700">Borrower Representations</h3>
             <p>The Borrower represents and covenants that the Borrower:</p>
             <ul class="list-disc pl-4 space-y-1 text-zinc-600 text-justify">
                <li>will use the Loan amount for legitimate purposes.</li>
                <li>will not use the Loan for any speculative, antisocial, or prohibited purposes. If the Loan funds have been used for purposes as stated above, we shall be entitled to do all acts and things that we deem necessary to comply with its policies. The Borrower agrees to bear all costs and expenses incurs as a result thereof.</li>
                <li>shall notify, within 7 calendar days, if any information given by the Borrower changes. In the specific event of a change in address due to relocation or any other reason, the Borrower shall intimate the new address as soon as possible but no later than 15 days of such a change.</li>
                <li>information of the Borrower with us is correct, complete, and updated.</li>
                <li>has read and understood the Privacy Policy available on our website.</li>
                <li></li>
             </ul>
        </div>

        <!-- Notice -->
         <div class="text-[10px] space-y-2 avoid-break mt-4">
            <h3 class="font-bold border-b border-zinc-300 pb-1 uppercase text-zinc-700">Notice</h3>
            <p class="text-zinc-600 text-justify">
                We may send Loan-related notices, statements, or any other communication to the Borrower by in-app messages, short message system (SMS), Whatsapp messaging service, electronic mail, ordinary prepaid post, or personal delivery to Borrower’s registered communication address. Communication and notices sent by in-app messages/facsimile/SMS/email will be considered to have been sent and received by the Borrower on the same day irrespective of carrier delays. Communication and notices sent by pre-paid mail will be considered to have been delivered on the day immediately after the date of posting.
            </p>
         </div>

        <!-- Consent to Disclose & Detailed Terms -->
        <div class="space-y-4 text-justify mt-4 pt-4 border-t border-zinc-200 text-[10px] text-zinc-600 avoid-break">
            <h3 class="font-bold uppercase text-zinc-700 text-xs">Consent to Disclose</h3>
            <ul class="list-disc pl-5 space-y-2">
                 <li><strong>Verification &amp; Credit Bureau Consent:</strong> By applying through the Lender’s portal and authenticating through SMS/WhatsApp/Email OTP, the Borrower authorizes the Lender and its authorized partners to obtain credit bureau reports and conduct necessary KYC, document, employment, salary, banking and reference verification for loan processing, monitoring and servicing, subject to applicable laws.</li>
                 <li>The Borrower has no objection in and gives consent for sharing Loan details including Borrower’s personal details to branches, affiliates, services providers, agents, contractors, surveyors, agencies, credit bureaus, etc. in or outside India, to enable us to provide services under the arrangement with the third parties including customized solutions and marketing services. The Borrower confirms that the authorization given above shall be valid till written communication of withdrawal of Borrower’s consent is acknowledged by us.</li>
                 <li>The Borrower understands and accepts the risks involved in sharing personal information including sensitive personal information like account details with a third party.</li>
                 <li>The Borrower consents to share Borrower’s personal information with third parties for processing, statistical or risks analysis, conducting credit or anti-money laundering checks, designing financial services or related products, marketing financial services or related products, customer recognition on our website/app, offering relevant product and service offers to customers, etc.</li>
                 <li>The Borrower agrees that we may disclose Borrower’s information to the Reserve Bank of India, other statutory/regulatory authorities, arbitrator, credit bureaus, local authorities, credit rating agency, information utility, marketing agencies, and service providers if required.</li>
                 <li>The Borrower authorizes to provide monthly details of the Loan Account and the credit facilities extended to the Borrower to credit information companies. We may obtain information on credit facilities availed by the Borrower from other financial institutions to determine whether we can extend additional credit facilities. On the regularization of the Borrowers account, we will update the credit information companies accordingly.</li>
                 <li>The Borrower authorizes to verify any of the information of the Borrower including Borrower’s credit standing from anyone we may consider appropriate including credit bureaus, local authority, credit rating agencies etc.</li>
                 <li>The Borrower authorizes us to inform Borrower’s employer of any default in repayment and agrees to do things necessary to fulfill Borrower’s obligations.</li>
                 <li>Our records about the Loan shall be conclusive and binding on the Borrower.</li>
                 <li>In case of default in repayment of the Loan amount, Borrower authorizes us and our collection assistance specialist engaged, to contact Borrower over phone, office or visit Borrower’s residence or such other place where Borrower is located.</li>
                 <li><strong>Reference Contact in Default:</strong> In case of repayment default, the Borrower authorizes the Lender to contact the references provided by the Borrower, including friends/family, solely for establishing contact and facilitating repayment, subject to applicable laws and regulatory guidelines.</li>
            </ul>
             <div class="mt-2 space-y-2">
                <p><strong>Effective Date</strong> – These Terms of Agreement shall be effective from the date of disbursal of the loan amount.</p>
                <p><strong>Assignment</strong> – The Borrower agrees that, with or without intimation to the Borrower, be authorized to sell and /or assign to any third party, the Loan and all outstanding dues under this Agreement, in any manner, in whole or in part, and on such terms as we may decide. Any such sale or assignment shall bind the Borrower, and the Borrower shall accept the third party as its sole creditor or creditor jointly with us and in such event, the Borrower shall pay us or such creditor or as we may direct, the outstanding amounts due from the Borrower under this Agreement.</p>
                <p><strong>Governing Law & Jurisdiction</strong> – The Loan shall be governed by the laws of India and all claims and disputes arising out of or in connection with the Loan shall be settled by arbitration. Any arbitration award/ direction passed shall be final and binding on the parties. The language of the arbitration shall be English/Hindi and the venue of such arbitration shall be in New Delhi.</p>
            </div>
        </div>

    </div>

    <!-- Signatures -->
    <div class="mt-8 pt-4 flex justify-between items-end avoid-break">
        <div class="text-left relative">
           <div class="mb-2">
                <p class="font-bold text-zinc-900 text-sm">Authorized Signatory</p>
                <p class="font-bold text-zinc-900 text-sm">Lendigo Microcare</p>
                <p class="text-[9px] text-zinc-500">Operating as Immediate Salary</p>
                <p class="font-bold text-zinc-900 text-sm">Udaipur, Rajasthan</p>
                <div class="mt-4">
                   <p class="font-bold text-zinc-900 text-sm">Authorized Signatory</p>
                   <p class="text-[10px] text-zinc-500 mt-1">For Lendigo Microcare</p>
                </div>
            </div>
            
            <div class="mt-4 text-[10px] text-zinc-500">
               ${data.loanAccountNumber
                 ? `Loan account: ${data.loanAccountNumber}`
                 : (data.leadId ? `Lead ID: ${data.leadId}` : '')}
            </div>
        </div>
        
         <div class="text-right">
             <div class="h-16 w-32 mb-2 border-b border-zinc-300"></div>
             <p class="text-[10px] text-zinc-900 font-bold uppercase">Borrower's Signature</p>
             <p class="text-[8px] text-zinc-500">(Digitally Accepted)</p>
         </div>
    </div>
    `;
};

const getSanctionLetterTemplate = (data) => {
    return `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Sanction Letter</title>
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
        .font-normal { font-weight: 400; }
        .uppercase { text-transform: uppercase; }
        .tracking-wider { letter-spacing: 0.05em; }
        .tracking-wide { letter-spacing: 0.025em; }
        .underline { text-decoration: underline; }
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
        .bg-zinc-800 { background-color: #27272a; }
        .bg-zinc-50 { background-color: #fafafa; }
        .bg-green-50 { background-color: #f0fdf4; }
        .text-green-900 { color: #14532d; }
        .bg-blue-50 { background-color: #eff6ff; }
        .text-blue-900 { color: #1e3a8a; }
        .text-blue-600 { color: #2563eb; }
        .text-white { color: white; }
        .flex { display: flex; }
        .flex-col { flex-direction: column; }
        .justify-between { justify-content: space-between; }
        .items-start { align-items: flex-start; }
        .items-end { align-items: flex-end; }
        .self-start { align-self: flex-start; }
        .border-b-2 { border-bottom-width: 2px; border-bottom-style: solid; }
        .border-b { border-bottom-width: 1px; border-bottom-style: solid; }
        .border-t { border-top-width: 1px; border-top-style: solid; }
        .border-zinc-800 { border-color: #27272a; }
        .border-zinc-300 { border-color: #d4d4d8; }
        .border-zinc-200 { border-color: #e4e4e7; }
        .p-4 { padding: 1rem; }
        .px-3 { padding-left: 0.75rem; padding-right: 0.75rem; }
        .py-1\.5 { padding-top: 0.375rem; padding-bottom: 0.375rem; }
        .pb-4 { padding-bottom: 1rem; }
        .pt-4 { padding-top: 1rem; }
        .pb-1 { padding-bottom: 0.25rem; }
        .m-0 { margin: 0; }
        .mb-1 { margin-bottom: 0.25rem; }
        .mb-2 { margin-bottom: 0.5rem; }
        .mb-6 { margin-bottom: 1.5rem; }
        .mt-1 { margin-top: 0.25rem; }
        .mt-2 { margin-top: 0.5rem; }
        .mt-4 { margin-top: 1rem; }
        .mt-6 { margin-top: 1.5rem; }
        .mt-8 { margin-top: 2rem; }
        .w-full { width: 100%; }
        .w-auto { width: auto; }
        .w-12 { width: 3rem; }
        .w-1\/3 { width: 33.333333%; }
        .w-32 { width: 8rem; }
        .h-12 { height: 3rem; }
        .h-16 { height: 4rem; }
        .object-contain { object-fit: contain; }
        .relative { position: relative; }
        .list-decimal { list-style-type: decimal; }
        .list-disc { list-style-type: disc; }
        .pl-5 { padding-left: 1.25rem; }
        .pl-4 { padding-left: 1rem; }
        .space-y-4 > * + * { margin-top: 1rem; }
        .space-y-2 > * + * { margin-top: 0.5rem; }
        .space-y-1 > * + * { margin-top: 0.25rem; }
        .page-break { page-break-after: always; }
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
        
        table {
            width: 100%;
            border-collapse: collapse;
            font-size: 10px;
        }
        th, td {
            border: 1px solid #e5e7eb;
            padding: 6px 8px;
            text-align: left;
        }
        th {
            background-color: #f9fafb;
            font-weight: 600;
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
<body class="bg-white text-zinc-900 mx-auto max-w-210mm">
    ${getSanctionLetterBody(data)}
    <!-- Footer -->
    <div class="footer">
        System Generated Document | ${data.websiteUrl}
    </div>
</body>
</html>
    `;
};

module.exports = { getSanctionLetterTemplate, getSanctionLetterBody };
