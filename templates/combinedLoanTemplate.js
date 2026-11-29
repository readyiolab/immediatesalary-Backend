const { getSanctionLetterBody } = require('./sanctionLetterTemplate');
const { getLoanAgreementBody } = require('./loanAgreementTemplate');

const getCombinedLoanTemplate = (data) => {
    return `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Loan Documents</title>
    <style>
        /* Modern System Font Stack - No external dependencies for stability */
        body { 
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji"; 
            -webkit-print-color-adjust: exact; 
            print-color-adjust: exact;
            margin: 0;
            padding: 0;
            background-color: white;
            color: #18181b;
        }

        .page {
            width: 210mm;
            min-height: 297mm;
            padding: 15mm;
            margin: 0 auto;
            position: relative;
            background: white;
            box-sizing: border-box;
        }

        .page-break {
            page-break-after: always;
        }

        /* Typography & Utilities from both templates */
        .font-bold { font-weight: 700; }
        .font-normal { font-weight: 400; }
        .uppercase { text-transform: uppercase; }
        .tracking-wider { letter-spacing: 0.05em; }
        .underline { text-decoration: underline; }
        .text-lg { font-size: 1.125rem; line-height: 1.75rem; }
        .text-base { font-size: 1rem; line-height: 1.5rem; }
        .text-sm { font-size: 0.875rem; line-height: 1.25rem; }
        .text-xs { font-size: 12px; line-height: 1.25rem; }
        .text-10px { font-size: 10px; }
        .text-8px { font-size: 8px; }
        .text-right { text-align: right; }
        .text-center { text-align: center; }
        .text-justify { text-align: justify; }
        .text-zinc-900 { color: #18181b; }
        .text-zinc-600 { color: #52525b; }
        .text-zinc-500 { color: #71717a; }
        .bg-zinc-800 { background-color: #27272a; }
        .bg-zinc-50 { background-color: #fafafa; }
        .bg-green-50 { background-color: #f0fdf4; }
        .bg-blue-50 { background-color: #eff6ff; }
        .text-white { color: white; }
        .flex { display: flex; }
        .flex-col { flex-direction: column; }
        .justify-between { justify-content: space-between; }
        .items-start { align-items: flex-start; }
        .items-end { align-items: flex-end; }
        .border-b-2 { border-bottom: 2px solid #27272a; }
        .border-b { border-bottom: 1px solid #e5e7eb; }
        .border-t { border-top: 1px solid #e5e7eb; }
        .pb-4 { padding-bottom: 1rem; }
        .mb-6 { margin-bottom: 1.5rem; }
        .mt-4 { margin-top: 1rem; }
        .mt-8 { margin-top: 2rem; }
        .w-full { width: 100%; }
        .h-12 { height: 3rem; }
        .h-16 { height: 4rem; }
        .avoid-break { break-inside: avoid; page-break-inside: avoid; }
        
        .watermark {
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%) rotate(-45deg);
            font-size: 8rem;
            font-weight: 900;
            color: rgba(0, 0, 0, 0.03);
            z-index: 0;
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
        th { background-color: #f9fafb; font-weight: 600; }

        .section-title {
            font-weight: 700;
            text-transform: uppercase;
            border-bottom: 1px solid #e4e4e7;
            padding-bottom: 4px;
            margin-top: 20px;
            margin-bottom: 10px;
            color: #27272a;
        }
        .list-decimal { list-style-type: decimal; padding-left: 20px; }
        .list-disc { list-style-type: disc; padding-left: 20px; }
        .space-y-4 > * + * { margin-top: 1rem; }
        .space-y-2 > * + * { margin-top: 0.5rem; }

        @page {
            margin: 0;
            size: A4 portrait;
        }
    </style>
</head>
<body>
    <!-- Section 1: Sanction Letter -->
    <div class="page">
        ${getSanctionLetterBody(data)}
    </div>

    <div class="page-break"></div>

    <!-- Section 2: Loan Agreement -->
    <div class="page">
        ${getLoanAgreementBody(data)}
    </div>
</body>
</html>
    `;
};

module.exports = { getCombinedLoanTemplate };
