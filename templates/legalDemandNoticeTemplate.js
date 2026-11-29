function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatInr(value) {
    return `₹${Number(value || 0).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

function formatDate(value) {
    if (!value) return '—';
    const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
    if (Number.isNaN(date.getTime())) return escapeHtml(value);
    return date.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    });
}

function renderLegalDemandNotice(data) {
    const borrower = data.borrower || {};
    const loan = data.loan || {};
    const principal = Number(loan.principalOutstanding || 0);
    const charges = Number(loan.chargesOutstanding || 0);
    const total = Number(loan.totalOutstanding || 0);
    const chargeRow = charges > 0
        ? `<tr><td>Charges recorded on the loan account</td><td>${formatInr(charges)}</td></tr>`
        : '';
    const noticeDate = formatDate(data.asOfDate);

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <style>
    @page { size: A4; margin: 41mm 12mm 28mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, Helvetica, sans-serif; color: #172033; font-size: 10.5pt; line-height: 1.48; }
    .meta { display: flex; justify-content: space-between; gap: 18px; font-size: 9pt; margin: 12px 0; }
    .classification { color: #8b1e22; font-size: 9pt; font-weight: 700; letter-spacing: .6px; text-align: center; }
    h1 { color: #7f1d1d; font-size: 18pt; text-align: center; margin: 6px 0 2px; }
    .subtitle { color: #475569; font-size: 9pt; text-align: center; margin: 0 0 16px; }
    .parties { width: 100%; border-collapse: collapse; margin: 12px 0 16px; }
    .parties td { width: 50%; border: 1px solid #cbd5e1; padding: 10px; vertical-align: top; }
    .label { display: block; color: #64748b; font-size: 8pt; font-weight: 700; letter-spacing: .4px; margin-bottom: 5px; }
    .urgent { border-left: 4px solid #b91c1c; background: #fff7f7; padding: 10px 12px; margin: 14px 0; color: #7f1d1d; }
    h2 { font-size: 11pt; color: #163b64; border-bottom: 1px solid #cbd5e1; padding-bottom: 5px; margin: 19px 0 8px; }
    p { margin: 6px 0; }
    table.amounts { width: 100%; border-collapse: collapse; margin: 8px 0; }
    .amounts th, .amounts td { border: 1px solid #cbd5e1; padding: 7px 8px; text-align: left; }
    .amounts th { background: #f1f5f9; color: #334155; font-size: 8.5pt; }
    .amounts td:last-child, .amounts th:last-child { text-align: right; white-space: nowrap; }
    .total { background: #f8fafc; font-weight: 700; }
    .demand { text-align: center; border: 1px solid #b91c1c; padding: 13px; margin: 14px 0; }
    .demand strong { display: block; color: #991b1b; font-size: 16pt; margin-top: 4px; }
    .small { color: #475569; font-size: 8.5pt; }
    .signoff { margin-top: 22px; }
  </style>
</head>
<body>
  <div class="meta">
    <span><b>Ref:</b> ${escapeHtml(loan.accountNumber || loan.applicationNumber)}</span>
    <span><b>Date:</b> ${noticeDate}</span>
    <span><b>Mode:</b> Email</span>
  </div>
  <div class="classification">CONFIDENTIAL — FOR THE NAMED BORROWER</div>
  <h1>DEMAND CUM LEGAL NOTICE</h1>
  <p class="subtitle">Issued in connection with the loan account identified below; subject to the executed agreement and applicable law.</p>

  <table class="parties"><tr>
    <td><span class="label">LENDER / CLAIMANT</span><b>Lendigo Microcare</b><br>Immediate Salary — Digital Lending Brand<br>Udaipur, Rajasthan</td>
    <td><span class="label">BORROWER / NOTICEE</span><b>${escapeHtml(borrower.name)}</b><br>${escapeHtml(borrower.address || 'Registered address not available')}<br>${borrower.email ? `Email: ${escapeHtml(borrower.email)}` : ''}</td>
  </tr></table>
  <div class="urgent"><b>ACCOUNT REVIEW REQUIRED</b><br>This communication concerns an overdue loan account. Please review the account details and contact the lender if you have already paid or dispute any amount.</div>

  <h2>SECTION 01 | Loan Facility &amp; Account Reference</h2>
  <p>This notice concerns loan account <b>${escapeHtml(loan.accountNumber || loan.applicationNumber)}</b>. The account information below is drawn from the lender’s system snapshot dated ${noticeDate}.</p>

  <h2>SECTION 02 | Repayment Status</h2>
  <p>The lender’s records show an unpaid repayment due on <b>${formatDate(loan.oldestOverdueDate)}</b>, which is <b>${Math.max(1, Number(loan.daysOverdue || 1))} day(s)</b> past due as of ${noticeDate}. If this information is incorrect or a payment is being reconciled, please contact the lender using the official channels shown in your customer account.</p>

  <h2>SECTION 03 | Statement of Account Amount</h2>
  <table class="amounts">
    <thead><tr><th>Particulars</th><th>Amount (INR)</th></tr></thead>
    <tbody>
      <tr><td>Outstanding repayment balance</td><td>${formatInr(principal)}</td></tr>
      ${chargeRow}
      <tr class="total"><td>Total shown as outstanding — ${noticeDate}</td><td>${formatInr(total)}</td></tr>
    </tbody>
  </table>
  <p class="small">This is an account snapshot, not an independent legal determination of recoverability. Any charges are subject to verification against the executed loan agreement, the lender’s ledger, and applicable law and regulatory requirements. Please request a reconciliation if needed.</p>

  <h2>SECTION 04 | Request for Payment</h2>
  <div class="demand">AMOUNT SHOWN AS OUTSTANDING<strong>${formatInr(total)}</strong><p>We request that you regularise the account within seven (7) days of receipt of this notice, or contact the lender within that period to discuss the account.</p></div>
  <p>Use only the repayment channels displayed in your authenticated customer account. Do not transfer funds to a personal account or an unverified representative. Retain the payment receipt for your records.</p>

  <h2>SECTION 05 | Dispute, Prior Payment or Reconciliation</h2>
  <p>If you have already paid, or dispute any part of the account, please contact the lender through the official support channel shown in your customer account and provide the transaction reference or supporting documents. The lender will review the account and correct any discrepancy identified.</p>

  <h2>SECTION 06 | Further Steps</h2>
  <p>If the account remains unresolved, the lender may consider remedies available under the executed agreement and applicable law, after reviewing the account and regulatory requirements. Any credit reporting will be carried out only as permitted by applicable law. No contact with an employer, family member, or other unauthorised third party is requested or authorised by this notice.</p>

  <h2>SECTION 07 | Repayment Arrangement</h2>
  <p>If you are experiencing difficulty, please contact the lender promptly to discuss whether an arrangement is available. Any approved change to the repayment terms will be effective only when confirmed by the lender in writing.</p>

  <h2>SECTION 08 | Reservation of Rights</h2>
  <p>The lender reserves rights and remedies available under the executed agreement and applicable law. This notice does not waive any rights, and it is not a substitute for review of the underlying loan documents or account ledger.</p>

  <div class="signoff">Yours faithfully,<br><br><b>Authorised Representative</b><br>Legal &amp; Collections Department<br>For and on behalf of Lendigo Microcare<br>Immediate Salary — Digital Lending Brand</div>
</body>
</html>`;
}

module.exports = { renderLegalDemandNotice };
