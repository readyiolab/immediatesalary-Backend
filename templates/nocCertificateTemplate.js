const { getLogoHtml } = require('./logoAsset');
const { getNocSignHtml } = require('./nocSignAsset');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getNocCertificateBody(data) {
  const signatoryName = data.signatoryName || null;
  const signatoryDesignation = data.signatoryDesignation || 'Authorized Signatory';
  const companyLegalName = data.companyLegalName || 'Lendigo Microcare';
  const brandName = data.brandName || 'Immediate Salary';

  return `
    <div class="certificate-frame">
      <div class="header avoid-break">
        <div class="header-left">
          ${getLogoHtml()}
          <p class="brand-line">${escapeHtml(brandName)}</p>
          <p class="legal-line">Under the umbrella of ${escapeHtml(companyLegalName)}</p>
        </div>
        <div class="header-right">
          <p class="company-name">${escapeHtml(companyLegalName)}</p>
          <p>CIN: U85300UP2020NPL139208</p>
          <p>Regd. Office: S. No. 5, Baldevi Tawar, Suhag Nagar,</p>
          <p>Firozabad, Uttar Pradesh - 283203</p>
          <p>Web: immediatesalary.com</p>
          <p>Phone: +91 9116010529</p>
        </div>
      </div>

      <div class="title-block avoid-break">
        <div class="title-rule"></div>
        <h1>NO OBJECTION CERTIFICATE</h1>
        <div class="title-rule"></div>
      </div>

      <div class="meta-row avoid-break">
        <div>
          <span class="meta-label">NOC No.</span>
          <span class="meta-value mono">${escapeHtml(data.nocNumber)}</span>
        </div>
        <div>
          <span class="meta-label">Issue Date</span>
          <span class="meta-value">${escapeHtml(data.issueDate)}</span>
        </div>
      </div>

      <div class="section avoid-break">
        <h2>Customer details</h2>
        <table class="detail-table">
          <tr>
            <td class="label">Customer Name</td>
            <td class="value">${escapeHtml(data.customerName)}</td>
          </tr>
          <tr>
            <td class="label">Lead ID</td>
            <td class="value mono">${escapeHtml(data.leadId || '—')}</td>
          </tr>
          <tr>
            <td class="label">Loan Account No.</td>
            <td class="value mono">${escapeHtml(data.loanAccountNumber || data.loanRef || '—')}</td>
          </tr>
          ${
            data.address
              ? `<tr><td class="label">Address</td><td class="value">${escapeHtml(data.address)}</td></tr>`
              : ''
          }
        </table>
      </div>

      <div class="section avoid-break">
        <h2>Loan / account particulars</h2>
        <table class="detail-table">
          <tr>
            <td class="label">Loan amount</td>
            <td class="value">Rs ${escapeHtml(data.loanAmount)}</td>
          </tr>
          <tr>
            <td class="label">Total amount repaid</td>
            <td class="value">Rs ${escapeHtml(data.totalRepaid)}</td>
          </tr>
          <tr>
            <td class="label">Account closed on</td>
            <td class="value">${escapeHtml(data.closedOn)}</td>
          </tr>
        </table>
      </div>

      <div class="section declaration avoid-break">
        <h2>Declaration</h2>
        <p>
          This is to certify that <strong>${escapeHtml(data.customerName)}</strong>
          held a loan account
          <span class="mono"><strong>${escapeHtml(data.loanAccountNumber || data.loanRef)}</strong></span>
          with <strong>${escapeHtml(brandName)}</strong>
          (operated by <strong>${escapeHtml(companyLegalName)}</strong>).
        </p>
        <p>
          The said loan account has been closed on
          <strong>${escapeHtml(data.closedOn)}</strong>
          and, as per our records, there are <strong>no dues outstanding</strong>
          against this account as on the date of issue of this certificate.
        </p>
        <p>
          Accordingly, <strong>${escapeHtml(companyLegalName)}</strong> has
          <strong>no objection</strong> to the customer using this certificate for
          lawful purposes that require confirmation of loan closure / no dues,
          including submission to employers, landlords, or other third parties,
          as may be applicable.
        </p>
        <p class="note">
          This certificate is system-generated and is valid as of the issue date stated above.
          For verification, please contact ${escapeHtml(brandName)} at immediatesalary.com
          or +91 9116010529.
        </p>
      </div>

      <div class="auth-section avoid-break">
        <div class="auth-copy">
          <p class="auth-heading">For ${escapeHtml(companyLegalName)}</p>
          <div class="sign-wrap">
            ${getNocSignHtml({ height: 92 })}
          </div>
          ${signatoryName ? `<p class="signatory-name">${escapeHtml(signatoryName)}</p>` : ''}
          <p class="signatory-role">${escapeHtml(signatoryDesignation)}</p>
          <p class="signatory-company">${escapeHtml(companyLegalName)}</p>
          <p class="sign-date">Date: ${escapeHtml(data.signatureDate || data.issueDate)}</p>
        </div>
      </div>

      <div class="footer-bar">
        <p>${escapeHtml(brandName)} | ${escapeHtml(companyLegalName)}</p>
        <p>immediatesalary.com | +91 9116010529 | System Generated Document</p>
      </div>
    </div>
  `;
}

function buildNocCertificateHtml(data) {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <title>NOC - ${escapeHtml(data.nocNumber || 'Certificate')}</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');

    body {
      font-family: 'Inter', 'Segoe UI', Arial, sans-serif;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
      margin: 0;
      padding: 12mm;
      background: #ffffff;
      color: #18181b;
      font-size: 11px;
      line-height: 1.45;
    }

    .certificate-frame {
      border: 1.5px solid #27272a;
      padding: 18px 20px 14px;
      min-height: 250mm;
      box-sizing: border-box;
      position: relative;
    }

    .header {
      display: flex;
      justify-content: space-between;
      gap: 16px;
      border-bottom: 1.5px solid #3f3f46;
      padding-bottom: 12px;
      margin-bottom: 14px;
    }

    .header-left img {
      height: 48px !important;
      margin-bottom: 6px !important;
    }

    .brand-line {
      font-size: 13px;
      font-weight: 700;
      margin: 0;
      color: #18181b;
    }

    .legal-line {
      font-size: 9px;
      color: #71717a;
      margin: 2px 0 0;
    }

    .header-right {
      text-align: right;
      font-size: 9px;
      color: #52525b;
      line-height: 1.35;
      max-width: 48%;
    }

    .header-right .company-name {
      font-size: 12px;
      font-weight: 700;
      color: #18181b;
      margin: 0 0 4px;
    }

    .header-right p { margin: 0; }

    .title-block {
      text-align: center;
      margin: 10px 0 16px;
    }

    .title-block h1 {
      margin: 8px 0;
      font-size: 18px;
      letter-spacing: 0.12em;
      font-weight: 700;
      color: #18181b;
    }

    .title-rule {
      height: 1px;
      background: #a1a1aa;
      width: 70%;
      margin: 0 auto;
    }

    .meta-row {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 16px;
      padding: 8px 10px;
      background: #fafafa;
      border: 1px solid #e4e4e7;
    }

    .meta-label {
      display: block;
      font-size: 8px;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: #71717a;
      font-weight: 600;
      margin-bottom: 2px;
    }

    .meta-value {
      font-size: 12px;
      font-weight: 600;
      color: #18181b;
    }

    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }

    .section { margin-bottom: 14px; }

    .section h2 {
      margin: 0 0 6px;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: #3f3f46;
      border-bottom: 1px solid #e4e4e7;
      padding-bottom: 4px;
    }

    .detail-table {
      width: 100%;
      border-collapse: collapse;
    }

    .detail-table td {
      padding: 4px 0;
      vertical-align: top;
      font-size: 11px;
    }

    .detail-table .label {
      width: 34%;
      color: #71717a;
      font-weight: 500;
    }

    .detail-table .value {
      color: #18181b;
      font-weight: 600;
    }

    .declaration p {
      margin: 0 0 8px;
      text-align: justify;
      font-size: 11px;
      color: #27272a;
    }

    .declaration .note {
      font-size: 9px;
      color: #71717a;
      margin-top: 10px;
    }

    .auth-section {
      margin-top: 22px;
      display: flex;
      justify-content: flex-end;
    }

    .auth-copy {
      width: 46%;
      text-align: left;
      min-height: 130px;
    }

    .auth-heading {
      font-size: 11px;
      font-weight: 700;
      margin: 0 0 6px;
    }

    .sign-wrap {
      display: inline-block;
      background: #ffffff;
      border: 1px solid #f4f4f5;
      margin-bottom: 4px;
    }

    .signatory-name {
      margin: 2px 0 0;
      font-size: 11px;
      font-weight: 700;
    }

    .signatory-role,
    .signatory-company,
    .sign-date {
      margin: 1px 0 0;
      font-size: 10px;
      color: #3f3f46;
    }

    .footer-bar {
      margin-top: 20px;
      padding-top: 8px;
      border-top: 1px solid #e4e4e7;
      text-align: center;
      font-size: 8px;
      color: #a1a1aa;
    }

    .footer-bar p { margin: 1px 0; }

    .avoid-break { break-inside: avoid; page-break-inside: avoid; }

    @page {
      size: A4 portrait;
      margin: 8mm;
    }
  </style>
</head>
<body>
  ${getNocCertificateBody(data)}
</body>
</html>
  `;
}

module.exports = {
  buildNocCertificateHtml,
  getNocCertificateBody,
};
