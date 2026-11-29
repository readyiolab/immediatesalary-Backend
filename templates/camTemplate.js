const { getLogoHtml } = require('./logoAsset');

const getCAMTemplate = (data) => {
    return `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Credit Approval Memo</title>
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700&family=Inter:wght@400;500;600&display=swap');
        
        :root {
            --primary: #1e3a8a;
            --primary-light: #eff6ff;
            --secondary: #64748b;
            --success: #059669;
            --text-dark: #0f172a;
            --text-muted: #64748b;
            --border: #e2e8f0;
            --bg-light: #f8fafc;
        }

        body { 
            font-family: 'Inter', sans-serif; 
            -webkit-print-color-adjust: exact; 
            print-color-adjust: exact;
            margin: 0;
            padding: 0;
            background-color: white;
            color: var(--text-dark);
            line-height: 1.5;
        }

        .page {
            padding: 40px;
            position: relative;
        }

        .watermark {
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%) rotate(-45deg);
            font-size: 80pt;
            color: rgba(226, 232, 240, 0.4);
            font-weight: 800;
            z-index: -1;
            white-space: nowrap;
            pointer-events: none;
            text-transform: uppercase;
            font-family: 'Outfit', sans-serif;
        }

        .header {
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            margin-bottom: 30px;
            padding-bottom: 20px;
            border-bottom: 1px solid var(--border);
        }

        .logo-container {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }

        .logo {
            height: 32px;
            object-fit: contain;
        }

        .company-name {
            font-family: 'Outfit', sans-serif;
            font-size: 14pt;
            font-weight: 700;
            color: var(--primary);
            letter-spacing: -0.02em;
        }

        .title-block {
            text-align: right;
        }

        .doc-label {
            display: inline-block;
            background-color: var(--primary);
            color: white;
            padding: 4px 12px;
            border-radius: 4px;
            font-size: 8pt;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            margin-bottom: 8px;
        }

        .title {
            font-family: 'Outfit', sans-serif;
            font-size: 20pt;
            font-weight: 800;
            margin: 0;
            color: var(--text-dark);
            letter-spacing: -0.01em;
        }

        .subtitle {
            font-size: 9pt;
            color: var(--text-muted);
            margin-top: 4px;
        }

        .summary-banner {
            background: linear-gradient(135deg, #1e3a8a 0%, #1e40af 100%);
            border-radius: 12px;
            padding: 20px;
            color: white;
            margin-bottom: 30px;
            display: flex;
            justify-content: space-between;
            align-items: center;
            box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);
        }

        .banner-item {
            display: flex;
            flex-direction: column;
            gap: 4px;
        }

        .banner-label {
            font-size: 7.5pt;
            text-transform: uppercase;
            font-weight: 600;
            opacity: 0.8;
            letter-spacing: 0.05em;
        }

        .banner-value {
            font-size: 14pt;
            font-weight: 700;
            font-family: 'Outfit', sans-serif;
        }

        .banner-divider {
            width: 1px;
            height: 35px;
            background-color: rgba(255, 255, 255, 0.2);
        }

        .section {
            margin-bottom: 25px;
            break-inside: avoid;
        }

        .section-header {
            display: flex;
            align-items: center;
            gap: 10px;
            margin-bottom: 12px;
            padding-bottom: 8px;
            border-bottom: 1px solid var(--border);
        }

        .section-title {
            font-family: 'Outfit', sans-serif;
            font-weight: 700;
            font-size: 11pt;
            text-transform: uppercase;
            color: var(--primary);
            letter-spacing: 0.05em;
        }

        .card {
            background-color: var(--bg-light);
            border-radius: 10px;
            padding: 16px;
            border: 1px solid var(--border);
        }

        .grid {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 16px;
        }

        .grid-item {
            display: flex;
            flex-direction: column;
            gap: 4px;
        }

        .item-label {
            font-size: 7.5pt;
            color: var(--text-muted);
            text-transform: uppercase;
            font-weight: 600;
            letter-spacing: 0.025em;
        }

        .item-value {
            font-size: 9.5pt;
            font-weight: 500;
            color: var(--text-dark);
        }

        .table-container {
            border-radius: 10px;
            overflow: hidden;
            border: 1px solid var(--border);
        }

        table {
            width: 100%;
            border-collapse: collapse;
            font-size: 9pt;
        }

        th {
            background-color: #f1f5f9;
            color: var(--text-muted);
            font-weight: 600;
            text-transform: uppercase;
            font-size: 7.5pt;
            padding: 10px 15px;
            text-align: left;
            border-bottom: 1px solid var(--border);
        }

        td {
            padding: 12px 15px;
            border-bottom: 1px solid var(--border);
            color: var(--text-dark);
            background-color: white;
        }

        tr:last-child td {
            border-bottom: none;
        }

        .status-badge {
            display: inline-block;
            padding: 4px 10px;
            border-radius: 9999px;
            font-size: 7.5pt;
            font-weight: 700;
            text-transform: uppercase;
            background-color: #dcfce7;
            color: #166534;
            border: 1px solid #bbf7d0;
        }

        .footer {
            margin-top: 50px;
            padding-top: 20px;
            border-top: 1px solid var(--border);
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-size: 8pt;
            color: var(--text-muted);
        }

        .footer-tagline {
            font-weight: 500;
        }

        @page {
            margin: 0;
            size: A4 portrait;
        }
    </style>
</head>
<body>

    <div class="page">
        <div class="watermark">APPROVED</div>

        <div class="header">
            <div class="logo-container">
                ${getLogoHtml()}
                <span class="company-name">Immediate Salary</span>
            </div>
            <div class="title-block">
                <span class="doc-label">Official Document</span>
                <h1 class="title">Credit Approval Memo</h1>
                <p class="subtitle">ID: ${data.applicationNumber} • Generated on ${data.todayDate}</p>
            </div>
        </div>

        <!-- Summary Banner -->
        <div class="summary-banner">
            <div class="banner-item">
                <span class="banner-label">Approved Limit</span>
                <span class="banner-value">&#8377;${data.approvedAmount}</span>
            </div>
            <div class="banner-divider"></div>
            <div class="banner-item">
                <span class="banner-label">Tenure</span>
                <span class="banner-value">${data.tenureDays} Days</span>
            </div>
            <div class="banner-divider"></div>
            <div class="banner-item">
                <span class="banner-label">Monthly Salary</span>
                <span class="banner-value">&#8377;${data.monthlySalary}</span>
            </div>
            <div class="banner-divider"></div>
            <div class="banner-item">
                <span class="banner-label">Application Status</span>
                <span class="status-badge" style="background-color: rgba(255,255,255,0.2); color: white; border: 1px solid rgba(255,255,255,0.4);">Approved</span>
            </div>
        </div>

        <!-- Personal Details -->
        <div class="section">
            <div class="section-header">
                <div class="section-title">Personal Information</div>
            </div>
            <div class="card">
                <div class="grid">
                    <div class="grid-item">
                        <span class="item-label">Full Name</span>
                        <span class="item-value">${data.fullName}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">PAN Number</span>
                        <span class="item-value" style="font-family: monospace; font-size: 10pt; font-weight: 700;">${data.panNumber}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Date of Birth</span>
                        <span class="item-value">${data.dob}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Personal Email</span>
                        <span class="item-value">${data.personalEmail}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Mobile Number</span>
                        <span class="item-value" style="font-weight: 600;">+91 ${data.mobile}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Gender</span>
                        <span class="item-value">${data.gender}</span>
                    </div>
                </div>
            </div>
        </div>

        <!-- Employment & Residence -->
        <div class="section">
            <div class="section-header">
                <div class="section-title">Employment & Residence</div>
            </div>
            <div class="card">
                <div class="grid">
                    <div class="grid-item" style="grid-column: span 1;">
                        <span class="item-label">Employer</span>
                        <span class="item-value">${data.employerName}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Employment Type</span>
                        <span class="item-value">${data.employmentType}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Total Experience</span>
                        <span class="item-value">${data.experienceYears}Y ${data.experienceMonths}M</span>
                    </div>
                    <div class="grid-item" style="grid-column: span 2;">
                        <span class="item-label">Current Residence</span>
                        <span class="item-value">${data.address}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Pincode</span>
                        <span class="item-value">${data.pincode}</span>
                    </div>
                </div>
            </div>
        </div>

        <!-- Banking & KYC -->
        <div class="section">
            <div class="section-header">
                <div class="section-title">KYC & Disbursal Banking</div>
            </div>
            <div class="card">
                <div class="grid">
                    <div class="grid-item">
                        <span class="item-label">Aadhaar Number</span>
                        <span class="item-value">XXXX-XXXX-${data.aadhaarNumber.slice(-4)}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Bank Name</span>
                        <span class="item-value">${data.bankName}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">IFSC Code</span>
                        <span class="item-value" style="font-family: monospace; font-weight: 600;">${data.ifscCode}</span>
                    </div>
                    <div class="grid-item" style="grid-column: span 1;">
                        <span class="item-label">Account Number</span>
                        <span class="item-value">${data.accountNumber}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Account Type</span>
                        <span class="item-value">${data.accountType}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Holder Name</span>
                        <span class="item-value">${data.accountHolderName}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">UPI ID</span>
                        <span class="item-value">${data.upiId}</span>
                    </div>
                </div>
            </div>
        </div>

        <!-- References -->
        <div class="section">
            <div class="section-header">
                <div class="section-title">Emergency References</div>
            </div>
            <div class="table-container">
                <table>
                    <thead>
                        <tr>
                            <th>Relation</th>
                            <th>Reference Person Name</th>
                            <th>Contact Number</th>
                            <th>Association</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr>
                            <td style="font-weight: 600; color: var(--primary);">Reference 1</td>
                            <td>${data.ref1Name}</td>
                            <td>${data.ref1Mobile}</td>
                            <td><span class="status-badge" style="background-color: #f1f5f9; color: #475569; border-color: #e2e8f0;">${data.ref1Relationship}</span></td>
                        </tr>
                        <tr>
                            <td style="font-weight: 600; color: var(--primary);">Reference 2</td>
                            <td>${data.ref2Name}</td>
                            <td>${data.ref2Mobile}</td>
                            <td><span class="status-badge" style="background-color: #f1f5f9; color: #475569; border-color: #e2e8f0;">${data.ref2Relationship}</span></td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>

        <!-- Financial Summary -->
        <div class="section">
            <div class="section-header">
                <div class="section-title">Term Summary</div>
            </div>
            <div class="card" style="background-color: #f1f5f9;">
                <div class="grid">
                    <div class="grid-item">
                        <span class="item-label">Interest (Daily)</span>
                        <span class="item-value">${data.dailyInterestRate}% Per Day</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Interest Amount</span>
                        <span class="item-value">&#8377;${data.interestAmount}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Total Repayment</span>
                        <span class="item-value">&#8377;${data.totalRepayment}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Agreement Type</span>
                        <span class="item-value">Digital E-Sign</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Platform Fee / PF</span>
                        <span class="item-value">&#8377;${data.totalFees || data.processingFee || data.platformFee || '0'}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">GST (18%)</span>
                        <span class="item-value">&#8377;${data.gstAmount}</span>
                    </div>
                    <div class="grid-item">
                        <span class="item-label">Total Deductions</span>
                        <span class="item-value">&#8377;${data.totalDeductible}</span>
                    </div>
                </div>
            </div>
        </div>

        <div class="footer">
            <div class="footer-tagline">Strictly Confidential • Administrator Credit Report</div>
            <div>Page 1 of 1</div>
        </div>
    </div>

</body>
</html>
    `;
};

module.exports = { getCAMTemplate };
