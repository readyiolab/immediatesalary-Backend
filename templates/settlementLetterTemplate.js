const { getLogoHtml } = require('./logoAsset');
const { getNocSignHtml } = require('./nocSignAsset');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** PDF-safe currency (₹ often renders as a box in headless Chromium). */
function money(value) {
  return `Rs.${escapeHtml(value || '0.00')}`;
}

function buildSettlementLetterHtml(data) {
  const companyLegalName = data.companyLegalName || 'Lendigo Microcare';
  const brandName = data.brandName || 'Immediate Salary';
  const signatoryDesignation = data.signatoryDesignation || 'Authorized Signatory';

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <title>Settlement letter - ${escapeHtml(data.letterNumber || '')}</title>
  <style>
    body {
      font-family: 'Segoe UI', Arial, sans-serif;
      margin: 0;
      padding: 14mm;
      color: #18181b;
      font-size: 12px;
      line-height: 1.5;
    }
    .frame { border: 1.5px solid #27272a; padding: 20px 22px; min-height: 250mm; box-sizing: border-box; }
    .header { display: flex; justify-content: space-between; gap: 16px; border-bottom: 1.5px solid #3f3f46; padding-bottom: 12px; }
    .brand { font-weight: 700; margin: 6px 0 0; }
    .muted { color: #3f3f46; margin: 0; }
    h1 { text-align: center; font-size: 18px; letter-spacing: 0.08em; margin: 22px 0 6px; }
    .meta { text-align: center; margin: 0 0 18px; color: #3f3f46; }
    table { width: 100%; border-collapse: collapse; margin: 14px 0 18px; }
    td { border: 1px solid #d4d4d8; padding: 8px 10px; }
    td.label { width: 42%; background: #fafafa; font-weight: 600; }
    .sign { margin-top: 28px; }
  </style>
</head>
<body>
  <div class="frame">
    <div class="header">
      <div>
        ${getLogoHtml()}
        <p class="brand">${escapeHtml(brandName)}</p>
        <p class="muted">Under the umbrella of ${escapeHtml(companyLegalName)}</p>
      </div>
      <div>
        <p class="brand">${escapeHtml(companyLegalName)}</p>
        <p class="muted">CIN: U85300UP2020NPL139208</p>
        <p class="muted">Web: immediatesalary.com</p>
        <p class="muted">Phone: +91 9116010529</p>
      </div>
    </div>
    <h1>SETTLEMENT LETTER</h1>
    <p class="meta">${escapeHtml(data.letterNumber || '')} · ${escapeHtml(data.issueDate || '')}</p>
    <p>To,<br/>${escapeHtml(data.customerName || 'Customer')}${data.address ? `<br/>${escapeHtml(data.address)}` : ''}</p>
    <p>This is to confirm that loan account <strong>${escapeHtml(data.loanRef || data.loanAccountNumber || '')}</strong> has been closed under a settlement.</p>
    <table>
      <tr><td class="label">Loan account</td><td>${escapeHtml(data.loanAccountNumber || data.loanRef || '—')}</td></tr>
      <tr><td class="label">Customer</td><td>${escapeHtml(data.customerName || '—')}</td></tr>
      <tr><td class="label">Original amount due</td><td>${money(data.originalDue)}</td></tr>
      ${
        data.partPaidSum
          ? `<tr><td class="label">Prior part payments (before settlement)</td><td>${money(data.partPaidSum)}</td></tr>`
          : ''
      }
      <tr><td class="label">Settlement amount collected</td><td>${money(
        data.settlementCash || data.amountSettled
      )}</td></tr>
      <tr><td class="label">Total amount collected from customer</td><td>${money(
        data.totalCollectedFromCustomer || data.partPaidSum || '0.00'
      )}</td></tr>
      <tr><td class="label">Amount waived</td><td>${money(data.waiver)}</td></tr>
      <tr><td class="label">Status</td><td>Settlement closed</td></tr>
    </table>
    <p>The unpaid balance above the settlement amount collected has been waived. Total amount collected from the customer is the sum of prior part payments only (settlement receipt is listed separately). This letter is the record of that settlement. A separate no-dues certificate, where applicable, is issued after the cooling period.</p>
    <div class="sign">
      ${getNocSignHtml({ height: 72 })}
      <p class="brand" style="margin-top:8px;">${escapeHtml(data.signatoryName || signatoryDesignation)}</p>
      <p class="muted">${escapeHtml(signatoryDesignation)}</p>
      <p class="muted">${escapeHtml(companyLegalName)}</p>
    </div>
  </div>
</body>
</html>`;
}

module.exports = { buildSettlementLetterHtml };
