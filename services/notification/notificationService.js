const nodemailer = require('nodemailer');
const axios = require('axios');
const { withNotificationRetry, withOtpDeliveryRetry, CircuitBreaker } = require('../../utils/infra/retry');
const {
  getZincEmailWrapper,
  emailGreeting,
  emailHeading,
  emailParagraph,
  emailDetailTable,
  emailNote,
  emailActionHint,
  emailSubheading,
  emailBulletList,
  emailSignoff,
  emailDisclaimer,
  formatInr,
  escapeHtml,
  buildActionPlainText,
} = require('../../utils/notification/emailLayout');
const brand = require('../../utils/brand');
const { getLogoDataUri } = require('../../templates/logoAsset');
const {
  twoFactorApiKey,
  twoFactorBaseUrl,
  smtpHost,
  smtpPort,
  smtpUser,
  smtpPass,
  emailFrom,
  otpExpiryMinutes,
  emailOtpExpiryMinutes,
  vextroWhatsAppEnabled,
  vextroApiKey,
} = require('../../config/dotenvConfig');
const {
  sendWhatsAppOTP,
  sendWhatsAppTemplate,
} = require('./vextroWhatsAppService');
const {
  DLT_SMS_HEADER,
  buildOtpSms,
  buildPaymentReminderSms,
} = require('../../utils/notification/dltSmsTemplates');
const {
  isSmsgwConfigured,
  sendTransactionalSms,
} = require('./smsgwService');

// Circuit breakers for notification services
const smsCircuitBreaker = new CircuitBreaker({ name: 'SMS', failureThreshold: 5, resetTimeout: 120000 });
const emailCircuitBreaker = new CircuitBreaker({ name: 'Email', failureThreshold: 5, resetTimeout: 120000 });

// Initialize Nodemailer transporter (pooled + timeouts for flaky SMTP)
let emailTransporter = null;
if (smtpHost && smtpUser && smtpPass) {
  const port = parseInt(smtpPort) || 465;
  emailTransporter = nodemailer.createTransport({
    host: smtpHost || 'smtp.gmail.com',
    port,
    secure: port === 465,
    auth: {
      user: smtpUser,
      pass: smtpPass
    },
    pool: true,
    maxConnections: 3,
    maxMessages: 100,
    rateDelta: 1000,
    rateLimit: 5,
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 20000,
    tls: {
      // Hostinger / shared SMTP sometimes present incomplete chains
      rejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== '0'
    }
  });
}

// Internal helper: Send SMS with retry and circuit breaker
const _sendSmsWithRetry = async (apiCall, context) => {
  return smsCircuitBreaker.execute(async () => {
    return withNotificationRetry(apiCall, context);
  }, () => {
    console.error(`[SMS:${context}] Circuit breaker open, SMS service unavailable`);
    throw new Error('SMS service temporarily unavailable');
  });
};

// Internal helper: Send Email with retry and circuit breaker
const _sendEmailWithRetry = async (mailOptions, context, { otp = false } = {}) => {
  if (!emailTransporter) {
    console.log(`[DEV] Email: ${context} - to ${mailOptions.to}`);
    return { success: true, message: 'Email sent (dev mode)' };
  }

  const retryFn = otp ? withOtpDeliveryRetry : withNotificationRetry;

  return emailCircuitBreaker.execute(async () => {
    return retryFn(async () => {
      const result = await emailTransporter.sendMail(mailOptions);
      return { success: true, messageId: result.messageId };
    }, context);
  }, () => {
    console.error(`[Email:${context}] Circuit breaker open, email service unavailable`);
    throw new Error('Email service temporarily unavailable');
  });
};

const DASHBOARD_URL = `${String(process.env.FRONTEND_URL || 'https://loan.immediatesalary.com').replace(/\/$/, '')}/dashboard`;

const buildActionMailOptions = ({
  to,
  subject,
  title,
  content,
  actionLabel = null,
  actionUrl = null,
  plainLines = [],
  wrapperOptions = {},
  extra = {},
}) => ({
  from: extra.from || `Immediate Salary <${emailFrom}>`,
  to,
  subject,
  text: buildActionPlainText(plainLines, actionLabel, actionUrl),
  html: getZincEmailWrapper(title, content, actionLabel, actionUrl, wrapperOptions),
  ...extra,
});

// Send Mobile OTP (DLT SMS first when configured → WhatsApp → 2Factor fallback)
const sendSMSOTP = async (mobile, otp) => {
  const hasSmsBackend = isSmsgwConfigured() || Boolean(twoFactorApiKey);

  try {
    // Console log OTP for debugging only in development
    if (process.env.NODE_ENV === 'development') {
      console.log(`[OTP] Sending OTP to ${mobile}: ${otp}`);
    }

    // 1. Preferred: web.smsgw.in with approved Lendigo Microcare DLT OTP template
    if (isSmsgwConfigured()) {
      const message = buildOtpSms(otp);
      const smsgwRes = await _sendSmsWithRetry(
        () => sendTransactionalSms({ mobile, text: message }),
        'SmsgwOTP'
      );
      console.info(
        `[OTP] Delivered via smsgw DLT SMS to ${String(mobile).slice(-4).padStart(String(mobile).length, '*')}`,
        JSON.stringify({
          ackid: smsgwRes.ackid || null,
          messageId: smsgwRes.messageId || null,
        })
      );
      return {
        success: true,
        channel: 'sms',
        messageId: smsgwRes.messageId || smsgwRes.ackid || 'OTP sent successfully',
        sessionId: smsgwRes.ackid || smsgwRes.messageId,
      };
    }

    // 2. WhatsApp only when DLT SMS gateway is not fully configured
    if (vextroWhatsAppEnabled && vextroApiKey) {
      try {
        const whatsappRes = await sendWhatsAppOTP(mobile, otp);
        if (whatsappRes?.success) {
          console.info(`[OTP] Delivered via WhatsApp to ${String(mobile).slice(-4).padStart(String(mobile).length, '*')}`);
          return {
            success: true,
            channel: 'whatsapp',
            messageId: whatsappRes.requestId || whatsappRes.sendRequestId || 'WhatsApp OTP sent',
            sessionId: whatsappRes.requestId || whatsappRes.sendRequestId,
          };
        }
      } catch (waError) {
        console.warn(
          `[NotificationService] Vextro WhatsApp OTP delivery failed for ${mobile}:`,
          waError.message
        );
        if (!hasSmsBackend && process.env.NODE_ENV !== 'development') {
          throw waError;
        }
      }
    }

    // 3. Legacy 2Factor fallback
    if (!twoFactorApiKey) {
      console.log(`[DEV] SMS OTP to ${mobile}: ${otp}`);
      return { success: true, message: 'OTP sent (dev mode)' };
    }

    const phoneNumber = `+91${String(mobile).replace(/^\+?91/, '').replace(/\D/g, '').slice(-10)}`;
    const templateName = 'AUTOGEN2';
    const otpValue = otp;
    const apiUrl = `${twoFactorBaseUrl}/${twoFactorApiKey}/SMS/${phoneNumber}/${templateName}/${otpValue}`;

    let response;
    try {
      response = await axios.get(apiUrl, {
        timeout: 10000
      });
    } catch (error) {
      if (error.response?.status === 400 || error.response?.status === 404) {
        // Must match DLT OTP template in docs/DLT_SMS_TEMPLATES.md
        const message = buildOtpSms(otp);
        const addonUrl = `${twoFactorBaseUrl}/${twoFactorApiKey}/ADDON_SERVICES/SEND/TSMS`;

        response = await axios.post(addonUrl, {
          From: DLT_SMS_HEADER,
          To: phoneNumber,
          Msg: message
        }, {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          timeout: 10000
        });
      } else {
        throw error;
      }
    }

    if (response.data && response.data.Status === 'Success') {
      return {
        success: true,
        channel: '2factor',
        messageId: response.data.Details || 'OTP sent successfully',
        sessionId: response.data.Details
      };
    }
    throw new Error(response.data?.Details || 'Failed to send OTP');
  } catch (error) {
    console.error('SMS OTP Error:', error.response?.data || error.message);

    if (process.env.NODE_ENV === 'development') {
      console.log(`[DEV FALLBACK] SMS OTP to ${mobile}: ${otp}`);
      return { success: true, message: 'OTP sent (dev fallback)' };
    }

    throw new Error('Failed to send SMS OTP');
  }
};

// Send Email OTP
const sendEmailOTP = async (email, otp) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Email OTP to ${email}: ${otp}`);
      return { success: true, message: 'OTP sent (dev mode)' };
    }

    const validityMins = emailOtpExpiryMinutes || otpExpiryMinutes || 10;
    const content = `
      ${emailHeading('Your login OTP')}
      ${emailParagraph(`Your Immediate Salary one-time password is below. It is valid for ${validityMins} minutes.`)}
      <p style="margin:16px 0;font-size:28px;font-weight:bold;letter-spacing:6px;color:#111111;font-family:monospace;">${escapeHtml(otp)}</p>
      ${emailNote('If you did not request this code, you can ignore this email. Check Spam/Promotions if you do not see it in Inbox.')}
    `;

    const mailOptions = {
      from: `Immediate Salary <${emailFrom}>`,
      to: email,
      subject: `${otp} is your Immediate Salary login OTP`,
      text: `Your Immediate Salary login OTP is ${otp}. Valid for ${validityMins} minutes. Do not share this code.`,
      html: getZincEmailWrapper('Your login OTP', content),
      priority: 'high',
      headers: {
        'X-Priority': '1',
        'X-MSMail-Priority': 'High',
      }
    };

    return await _sendEmailWithRetry(mailOptions, 'EmailOTP', { otp: true });
  } catch (error) {
    console.error('Email OTP Error:', error.message || error);
    throw new Error('Failed to send email OTP. Please try Resend in a moment.');
  }
};

// Send Office Email OTP
const sendOfficeEmailOTP = async (email, otp, name) => {
  try {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || typeof email !== 'string' || !emailRegex.test(email.trim())) {
      throw new Error(`Invalid recipient email address: "${email}"`);
    }

    if (!emailTransporter) {
      console.log(`[DEV] Office Email OTP to ${email}: ${otp}`);
      return { success: true, message: 'OTP sent (dev mode)' };
    }

    const content = `
      ${emailHeading('Office email verification')}
      ${emailGreeting(name)}
      ${emailParagraph('Use the OTP below to verify your office email for your loan application. It is valid for 10 minutes.')}
      <p style="margin:16px 0;font-size:22px;font-weight:bold;letter-spacing:4px;color:#111111;font-family:monospace;">${escapeHtml(otp)}</p>
      ${emailNote('If you did not request this OTP, please ignore this email.')}
    `;

    const mailOptions = {
      from: `Immediate Salary <${emailFrom}>`,
      to: email,
      subject: 'Immediate Salary — Office email verification OTP',
      text: `Dear ${name},\n\nYour office email verification OTP is ${otp}. Valid for 10 minutes.\n\nThis is an automated message from Immediate Salary.`,
      html: getZincEmailWrapper('Office email verification', content),
      priority: 'high'
    };

    return await _sendEmailWithRetry(mailOptions, 'OfficeEmailOTP', { otp: true });
  } catch (error) {
    console.error('Email Error:', error.message || error);
    throw new Error('Failed to send office verification email');
  }
};

// Send loan approval notification
const sendLoanApprovalEmail = async (email, name, applicationNumber, amount, tenureMonths, interestRate) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Loan approval email to ${email} - ₹${amount} for ${tenureMonths} months @ ${interestRate}%`);
      return { success: true };
    }

    // Calculate EMI using reducing balance method
    const P = parseFloat(amount);
    const r = parseFloat(interestRate) / 100 / 12; // Monthly interest rate
    const n = parseInt(tenureMonths);
    const emi = Math.round((P * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1) * 1000) / 1000;
    const totalPayable = Math.round(emi * n * 1000) / 1000;
    const totalInterest = Math.round((totalPayable - P) * 1000) / 1000;

    const content = `
      ${emailHeading('Loan approved')}
      ${emailGreeting(name)}
      ${emailParagraph(`Your loan application <strong>${escapeHtml(applicationNumber)}</strong> has been approved.`)}
      ${emailDetailTable([
        ['Approved amount', formatInr(P)],
        ['Monthly EMI', formatInr(emi)],
        ['Tenure', `${n} month${n > 1 ? 's' : ''}`],
      ])}
      ${emailParagraph('Disbursement will be processed to your registered bank account as per the loan schedule.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Loan approved (${applicationNumber})`,
      title: 'Loan approved',
      content,
      actionLabel: 'View loan account',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `Your loan application ${applicationNumber} has been approved for ${formatInr(P)}.`,
        'Disbursement will be processed to your registered bank account.',
      ],
    });

    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Email Error:', error);
    throw error;
  }
};

// Send disbursement notification
const sendDisbursementEmail = async (email, name, amount, accountNumber) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Disbursement email to ${email}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Loan amount credited')}
      ${emailGreeting(name)}
      ${emailParagraph('Your loan amount has been sent to your registered bank account.')}
      ${emailDetailTable([
        ['Amount', formatInr(amount)],
        ['Account', `****${escapeHtml(String(accountNumber).slice(-4))}`],
      ])}
      ${emailActionHint('Open your loan dashboard to view repayment details and track your account.')}
      ${emailNote('Depending on your bank, the credit may take up to 24 hours to reflect.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: 'Immediate Salary — Loan amount credited to your account',
      title: 'Loan amount credited',
      content,
      actionLabel: 'View loan account',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `Your loan amount of ${formatInr(amount)} has been credited to account ending ${String(accountNumber).slice(-4)}.`,
        'Open your dashboard to view repayment details.',
      ],
    });

    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Email Error:', error);
    throw error;
  }
};

// Send payment reminder SMS using 2Factor.in API (DLT-aligned copy)
const sendPaymentReminderSMS = async (mobile, amount, dueDate) => {
  try {
    const payUrl = `${String(process.env.FRONTEND_URL || 'https://loan.immediatesalary.com').replace(/\/$/, '')}/pay`;
    // Must match DLT payment-reminder template in docs/DLT_SMS_TEMPLATES.md (Rs, not ₹)
    const message = buildPaymentReminderSms(amount, dueDate, payUrl);

    if (!twoFactorApiKey) {
      console.log(`[DEV] Payment reminder to ${mobile}: ${message}`);
      return { success: true };
    }

    const phoneNumber = `+91${String(mobile).replace(/^\+?91/, '').replace(/\D/g, '')}`;

    // Using ADDON_SERVICE for custom messages
    const apiUrl = `${twoFactorBaseUrl}/${twoFactorApiKey}/ADDON_SERVICES/SEND/TSMS`;

    const response = await axios.post(apiUrl, {
      From: DLT_SMS_HEADER,
      To: phoneNumber,
      Msg: message
    }, {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      timeout: 10000
    });

    if (response.data && response.data.Status === 'Success') {
      return { success: true, messageId: response.data.Details };
    } else {
      throw new Error(response.data?.Details || 'Failed to send reminder SMS');
    }
  } catch (error) {
    console.error('2Factor SMS Error:', error.response?.data || error.message);

    // Fallback to dev mode if API fails
    if (process.env.NODE_ENV === 'development') {
      console.log(`[DEV FALLBACK] Payment reminder to ${mobile}: Rs ${amount} due on ${dueDate}`);
      return { success: true };
    }

    throw error;
  }
};

// Send loan closure notification (No Objection Certificate / Completion Letter)
const sendLoanClosureEmail = async (email, name, applicationNumber, amount, nocUrl = null) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Loan closure email to ${email} for application ${applicationNumber}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Loan account closed')}
      ${emailGreeting(name)}
      ${emailParagraph(`Your loan <strong>${escapeHtml(applicationNumber)}</strong> is closed after full repayment.`)}
      ${emailDetailTable([
        ['Total amount repaid', formatInr(amount)],
        ['Status', 'Fully repaid'],
      ])}
      ${emailParagraph('You may apply for a new loan from your dashboard when eligible.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Loan closed (${applicationNumber})`,
      title: 'Loan account closed',
      content,
      actionLabel: 'Open dashboard',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `Your loan ${applicationNumber} is closed after full repayment of ${formatInr(amount)}.`,
      ],
    });

    const result = await emailTransporter.sendMail(mailOptions);
    return { success: true, messageId: result.messageId };
  } catch (error) {
    console.error('Email Error:', error);
    throw error;
  }
};

const sendSettlementLetterEmail = async (email, name, applicationNumber, amountSettled, waiver, letterUrl) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Settlement letter email to ${email} for ${applicationNumber}: ${letterUrl || 'no url'}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Loan settled')}
      ${emailGreeting(name)}
      ${emailParagraph(`Your loan <strong>${escapeHtml(applicationNumber)}</strong> is closed under a settlement.`)}
      ${emailDetailTable([
        ['Total amount collected', formatInr(amountSettled)],
        ['Amount waived', formatInr(waiver)],
        ['Status', 'Settlement closed'],
      ])}
      ${letterUrl ? emailParagraph('Your settlement letter is attached as a download link below.') : ''}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Settlement letter (${applicationNumber})`,
      title: 'Settlement letter',
      content,
      actionLabel: letterUrl ? 'Download settlement letter' : 'Open dashboard',
      actionUrl: letterUrl || DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `Your loan ${applicationNumber} is closed under a settlement.`,
        `Total amount collected: ${formatInr(amountSettled)}. Amount waived: ${formatInr(waiver)}.`,
        letterUrl ? `Settlement letter: ${letterUrl}` : '',
      ].filter(Boolean),
    });

    const result = await emailTransporter.sendMail(mailOptions);
    return { success: true, messageId: result.messageId };
  } catch (error) {
    console.error('Settlement letter email error:', error);
    throw error;
  }
};

// --- New Notification Functions ---

const sendApplicationReceivedEmail = async (email, name, applicationNumber) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Application received email to ${email} for ${applicationNumber}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Application received')}
      ${emailGreeting(name)}
      ${emailParagraph(`We have received your loan application <strong>${escapeHtml(applicationNumber)}</strong>.`)}
      ${emailParagraph('Our team will review your details. We will notify you when there is an update.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Application received (${applicationNumber})`,
      title: 'Application received',
      content,
      actionLabel: 'Track application',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `We have received your loan application ${applicationNumber}.`,
        'Our team will review your details and notify you when there is an update.',
      ],
    });
    await emailTransporter.sendMail(mailOptions);
  } catch (error) { console.error('Email Error:', error); }
};

const sendDocumentReceivedEmail = async (email, name, applicationNumber, documentType) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Document received (${documentType}) email to ${email}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Document received')}
      ${emailGreeting(name)}
      ${emailParagraph(`We have received your <strong>${escapeHtml(documentType)}</strong> for application <strong>${escapeHtml(applicationNumber)}</strong>.`)}
      ${emailParagraph('This will help us process your application.')}
      ${emailActionHint('Track your application status on your dashboard.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Document received (${applicationNumber})`,
      title: 'Document received',
      content,
      actionLabel: 'Track application',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `We have received your ${documentType} for application ${applicationNumber}.`,
        'Track your application on the dashboard.',
      ],
    });
    await emailTransporter.sendMail(mailOptions);
  } catch (error) { console.error('Email Error:', error); }
};

const sendSanctionLetterEmail = async (email, name, applicationNumber, amount, sanctionUrl, loanDetails = {}) => {
  try {
    if (!email) {
      console.warn('[SanctionLetter] No recipient email — skipped');
      return { success: false, skipped: true };
    }
    if (!emailTransporter) {
      console.error(`[SanctionLetter] SMTP not configured — cannot email ${email} for ${applicationNumber}`);
      if (process.env.NODE_ENV !== 'production') {
        console.log(`[DEV] Sanction letter email to ${email} for ₹${amount}`);
        return { success: true, skipped: true };
      }
      throw new Error('SMTP is not configured (emailTransporter is null)');
    }

    let processingFeeRaw = loanDetails.processingFee;
    if (processingFeeRaw == null && loanDetails.process_fee != null) {
      processingFeeRaw =
        typeof loanDetails.process_fee === 'object'
          ? loanDetails.process_fee?.value
          : loanDetails.process_fee;
    }
    const processingFee = Number(processingFeeRaw ?? 0);
    const platformFee = Number(loanDetails.platformFee ?? loanDetails.platform_fee ?? 0);
    const verificationCharges = Number(
      loanDetails.kycVerificationFee ?? loanDetails.verificationCharges ?? 0
    );
    const convenienceCharges = Number(
      loanDetails.convenienceCharges ?? loanDetails.onBoardingFee ?? 0
    );
    const totalFees = Number(
      loanDetails.totalFees ??
        (processingFee + platformFee + verificationCharges + convenienceCharges) ??
        0
    );
    const gst = Number(loanDetails.gst ?? loanDetails.gstAmount ?? 0);
    const totalDeductible = Number(loanDetails.totalDeductible ?? loanDetails.totalDeductions ?? 0);
    const netDisbursedAmount = Number(
      loanDetails.netDisbursedAmount ?? loanDetails.disbursement_amount ?? loanDetails.netDisbursement ?? 0
    );
    const dailyInterestRate = loanDetails.dailyInterestRate ?? 0;
    const tenorDays = loanDetails.tenorDays ?? 0;
    const totalInterest = loanDetails.totalInterest ?? 0;
    const totalRepayable = loanDetails.totalRepayable ?? 0;
    const repaymentDate = loanDetails.repaymentDate ?? '';
    const nodalOfficer = loanDetails.nodalOfficer ?? {
      name: 'Mrs. Payal',
      phone: '+91 78274 86530',
      email: 'Support@immediatesalary.com',
      address: 'Property No.38(PART), SAINIK NAGAR, NAGLA ALBATIYA, Agra, Agra, Agra, Uttar Pradesh, India, 282010.',
    };

    const LOGO_URL = process.env.EMAIL_LOGO_URL || getLogoDataUri();
    const NBFC_NAME = brand.nbfcName;
    const CIN_NO = "U85300UP2020NPL139208";
    const ADDRESS = "Property No.38(PART), SAINIK NAGAR, NAGLA ALBATIYA, Agra, Agra, Agra, Uttar Pradesh, India, 282010.";
    const WEBSITE_URL = brand.websiteUrl;

    const loanAmt = parseFloat(amount || 0);

    // Logic to handle both decimal (0.0036) and percentage (0.36) rates
    let rawRate = parseFloat(dailyInterestRate || 0.36);
    let dailyRateDisplay = rawRate;
    let annRate = rawRate * 365;

    // If the rate is very small (like 0.0036), it's a decimal rate
    if (rawRate < 0.1) {
      dailyRateDisplay = Number((rawRate * 100).toFixed(3)).toString();
      annRate = (rawRate * 100 * 365).toFixed(3);
    } else {
      dailyRateDisplay = Number(rawRate.toFixed(3)).toString();
      annRate = (rawRate * 365).toFixed(3);
    }

    // Calculate dynamic fee percentages (single PF line uses total fee amount)
    const pfAmount = totalFees > 0 ? totalFees : processingFee + platformFee + verificationCharges + convenienceCharges;
    const pfPct = loanAmt > 0 ? Math.round((pfAmount / loanAmt) * 100000) / 1000 : 0;

    // Format the repayment date to match DD MMM YYYY
    let formattedRepayDate = repaymentDate;
    if (repaymentDate) {
      try {
        const d = new Date(repaymentDate + (repaymentDate.includes('T') ? '' : 'T00:00:00'));
        if (!isNaN(d.getTime())) {
          formattedRepayDate = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        }
      } catch (e) {
        // Fallback to raw date if parsing fails
      }
    }

    const sanctionDate = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

    const formatCurrency = (amount) => {
      const num = typeof amount === 'string' ? parseFloat(amount.replace(/,/g, '')) : Number(amount) || 0;
      return num.toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 3
      });
    };

    const safeName = escapeHtml(name);
    const safeAppNo = escapeHtml(applicationNumber);
    const loanAccountNumber = loanDetails.loanAccountNumber || loanDetails.loan_account_number || null;
    const safeLan = loanAccountNumber ? escapeHtml(loanAccountNumber) : null;

    const content = `
      <div style="font-family:Arial,Helvetica,sans-serif;color:#222222;line-height:1.5;font-size:13px;">
        <table width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px solid #cccccc;padding-bottom:12px;margin-bottom:16px;">
          <tr>
            <td width="55%">
              <img src="${LOGO_URL}" alt="Immediate Salary" style="height:32px;margin-bottom:6px;" />
              <p style="margin:0;font-size:14px;font-weight:bold;">Sanction letter / Key Fact Statement</p>
            </td>
            <td width="45%" align="right" style="font-size:11px;color:#555555;line-height:1.4;">
              <p style="margin:0;font-weight:bold;color:#111111;">${NBFC_NAME}</p>
              <p style="margin:2px 0 0 0;">CIN: ${CIN_NO}</p>
              <p style="margin:2px 0 0 0;">Regd. Office: ${ADDRESS}</p>
              <p style="margin:2px 0 0 0;">${WEBSITE_URL}</p>
              <p style="margin:6px 0 0 0;font-weight:bold;color:#111111;">Date: ${sanctionDate}</p>
            </td>
          </tr>
        </table>

        <p style="margin:0 0 8px 0;">Dear ${safeName},</p>
        <p style="margin:0 0 16px 0;text-align:justify;">
          We are pleased to inform you that your loan of <strong>₹${formatCurrency(loanAmt)}</strong> has been sanctioned.
          Please review the Key Fact Statement below and complete e-sign to proceed.
        </p>

        <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #cccccc;font-size:12px;margin-bottom:16px;">
          <tr>
            <td colspan="2" style="padding:8px 10px;font-weight:bold;border-bottom:1px solid #cccccc;background-color:#f7f7f7;">Key Fact Statement</td>
          </tr>
          <tr>
            <td width="48%" style="padding:8px 10px;border-bottom:1px solid #eeeeee;">${safeLan ? 'Loan account no.' : 'Sanction reference no.'}</td>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;font-weight:bold;font-family:monospace;">${safeLan || safeAppNo}</td>
          </tr>
          ${safeLan ? `
          <tr>
            <td width="48%" style="padding:8px 10px;border-bottom:1px solid #eeeeee;">Application reference no.</td>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;font-family:monospace;">${safeAppNo}</td>
          </tr>` : ''}
          <tr>
            <td width="48%" style="padding:8px 10px;border-bottom:1px solid #eeeeee;">Loan amount</td>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;font-weight:bold;">₹${formatCurrency(loanAmt)}</td>
          </tr>
          <tr>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;">Interest rate (annualised)</td>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;">${annRate}% p.a. (${dailyRateDisplay}% per day)</td>
          </tr>
          <tr>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;">Tenure</td>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;">${tenorDays} days</td>
          </tr>
          <tr>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;vertical-align:top;">Fees and charges (incl. GST)</td>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;">
              <table width="100%" cellpadding="0" cellspacing="0" style="font-size:11px;">
                <tr><td>Platform Fee / PF${pfPct ? ` (${pfPct}%)` : ''}</td><td align="right">₹${formatCurrency(pfAmount)}</td></tr>
                <tr><td style="padding-top:4px;border-top:1px solid #dddddd;font-weight:bold;">Total deductible</td><td align="right" style="padding-top:4px;border-top:1px solid #dddddd;font-weight:bold;">₹${formatCurrency(totalDeductible)}</td></tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;font-weight:bold;">Net disbursal amount</td>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;font-weight:bold;">₹${formatCurrency(netDisbursedAmount)}</td>
          </tr>
          <tr>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;font-weight:bold;">Total repayment amount</td>
            <td style="padding:8px 10px;border-bottom:1px solid #eeeeee;font-weight:bold;">₹${formatCurrency(totalRepayable)}</td>
          </tr>
          <tr>
            <td style="padding:8px 10px;">Repayment date</td>
            <td style="padding:8px 10px;font-weight:bold;">${formattedRepayDate}</td>
          </tr>
          <tr>
            <td style="padding:8px 10px;">Grievance Redressal Officer (Nodal)</td>
            <td style="padding:8px 10px;">
              ${escapeHtml(String(nodalOfficer.name))}<br/>
              Official No.: ${escapeHtml(String(nodalOfficer.phone))}<br/>
              Email: ${escapeHtml(String(nodalOfficer.email))}
            </td>
          </tr>
        </table>

        <p style="margin:0 0 8px 0;font-size:11px;font-weight:bold;">Terms and conditions</p>
        <ol style="margin:0 0 16px 0;padding-left:18px;font-size:11px;color:#444444;line-height:1.4;">
          <li>Interest rate as stated in this sanction letter.</li>
          <li>Net amount will be credited after fee deduction to your registered bank account.</li>
          <li>Delayed repayment attracts penal charges and recovery action.</li>
          <li>Loan must be used for legitimate purposes only.</li>
          <li>Inform us of any address change within 15 days.</li>
          <li>Repayment status may be reported to credit bureaus.</li>
        </ol>

        <p style="margin:0;font-size:11px;color:#666666;">Application: ${safeAppNo} · System generated</p>
      </div>
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Sanction letter (${applicationNumber})`,
      title: 'Sanction letter',
      content,
      actionLabel: 'Complete e-sign',
      actionUrl: sanctionUrl,
      wrapperOptions: { bare: true },
      plainLines: [
        `Dear ${name},`,
        `Your loan of ${formatInr(loanAmt)} for application ${applicationNumber} has been sanctioned.`,
        'Please review the sanction letter and complete e-sign to proceed.',
      ],
      extra: { from: `${NBFC_NAME} - Loans <${emailFrom}>` },
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Sanction letter email Error:', error);
    throw error;
  }
};

const sendEsignPendingEmail = async (email, name, applicationNumber) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] E-Sign pending email to ${email}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('E-sign required')}
      ${emailGreeting(name)}
      ${emailParagraph(`Application <strong>${escapeHtml(applicationNumber)}</strong> is ready for e-sign on your loan agreement.`)}
      ${emailActionHint('Complete e-sign on your dashboard to proceed with disbursement.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Please e-sign your loan documents (${applicationNumber})`,
      title: 'E-sign required',
      content,
      actionLabel: 'Complete e-sign',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `Application ${applicationNumber} is ready for e-sign on your loan agreement.`,
        'Complete e-sign on your dashboard to proceed with disbursement.',
      ],
    });
    await emailTransporter.sendMail(mailOptions);
  } catch (error) { console.error('Email Error:', error); }
};

/**
 * DigiLocker Aadhaar + PAN consent link for the customer.
 */
const sendDigiLockerLinkEmail = async (email, name, applicationNumber, accessUrl) => {
  try {
    if (!email || !accessUrl) {
      return { success: false, skipped: true, reason: 'missing_email_or_url' };
    }
    if (!emailTransporter) {
      console.log(`[DEV] DigiLocker link email to ${email}: ${accessUrl}`);
      return { success: true, skipped: true };
    }

    const safeApp = applicationNumber ? escapeHtml(String(applicationNumber)) : null;
    const content = `
      ${emailHeading('Complete DigiLocker verification')}
      ${emailGreeting(name)}
      ${emailParagraph(
        safeApp
          ? `Please complete Aadhaar + PAN verification via DigiLocker for application <strong>${safeApp}</strong>.`
          : 'Please complete Aadhaar + PAN verification via DigiLocker for your loan application.'
      )}
      ${emailActionHint('Open DigiLocker, share Aadhaar and PAN, then return to continue your application.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: safeApp
        ? `Immediate Salary — Complete DigiLocker verification (${applicationNumber})`
        : 'Immediate Salary — Complete DigiLocker verification',
      title: 'Complete DigiLocker verification',
      content,
      actionLabel: 'Open DigiLocker',
      actionUrl: accessUrl,
      wrapperOptions: { bare: true },
      plainLines: [
        `Dear ${name},`,
        safeApp
          ? `Please complete DigiLocker verification for application ${applicationNumber}.`
          : 'Please complete DigiLocker verification for your loan application.',
      ],
    });

    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('DigiLocker link email Error:', error.message || error);
    return { success: false, error: error.message };
  }
};

/**
 * Digitap Account Aggregator bank consent link for the customer.
 */
const sendAaConsentLinkEmail = async (email, name, applicationNumber, hostedUrl) => {
  try {
    if (!email || !hostedUrl) {
      return { success: false, skipped: true, reason: 'missing_email_or_url' };
    }
    if (!emailTransporter) {
      console.log(`[DEV] AA consent link email to ${email}: ${hostedUrl}`);
      return { success: true, skipped: true };
    }

    const safeApp = applicationNumber ? escapeHtml(String(applicationNumber)) : null;
    const content = `
      ${emailHeading('Complete bank consent')}
      ${emailGreeting(name)}
      ${emailParagraph(
        safeApp
          ? `Please complete one-time RBI-approved bank consent for application <strong>${safeApp}</strong>.`
          : 'Please complete one-time RBI-approved bank consent for your loan application.'
      )}
      ${emailActionHint('Open the secure bank link to share your bank statement via Account Aggregator. We do not need your bank password.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: safeApp
        ? `Immediate Salary — Complete bank consent (${applicationNumber})`
        : 'Immediate Salary — Complete bank consent',
      title: 'Complete bank consent',
      content,
      actionLabel: 'Open secure bank link',
      actionUrl: hostedUrl,
      wrapperOptions: { bare: true },
      plainLines: [
        `Dear ${name},`,
        safeApp
          ? `Please complete bank consent for application ${applicationNumber}.`
          : 'Please complete bank consent for your loan application.',
      ],
    });

    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('AA consent link email Error:', error.message || error);
    return { success: false, error: error.message };
  }
};

const sendPaymentReceivedEmail = async (email, name, amount, emiNumber) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Payment received email to ${email} for ₹${amount}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Payment received')}
      ${emailGreeting(name)}
      ${emailParagraph('Thank you. We have received your loan repayment.')}
      ${emailDetailTable([
        ['Amount', formatInr(amount)],
        ['Installment', `#${escapeHtml(emiNumber)}`],
      ])}
      ${emailParagraph('Your loan account has been updated.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Payment received (EMI ${emiNumber})`,
      title: 'Payment received',
      content,
      actionLabel: 'View loan account',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `We have received your repayment of ${formatInr(amount)} for installment #${emiNumber}.`,
      ],
    });
    await emailTransporter.sendMail(mailOptions);
  } catch (error) { console.error('Email Error:', error); }
};

// ==========================================
// STRICT LOAN JOURNEY EMAIL NOTIFICATIONS
// ==========================================

/**
 * 🔵 Incomplete application reminder — customer left mid-form
 */
const sendIncompleteApplicationReminderEmail = async (email, name, applicationNumber) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Incomplete application reminder to ${email} for ${applicationNumber || 'draft'}`);
      return { success: true };
    }

    const safeApp = applicationNumber ? escapeHtml(applicationNumber) : null;
    const content = `
      ${emailHeading('You left something unfinished')}
      ${emailGreeting(name)}
      ${emailParagraph(
        safeApp
          ? `Your loan application <strong>${safeApp}</strong> is still incomplete.`
          : 'Your loan application is still incomplete.'
      )}
      ${emailParagraph('You started applying but missed some steps. Log in to finish your application so we can continue reviewing your request.')}
      ${emailActionHint('Complete the remaining steps on your dashboard to pick up where you left off.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: safeApp
        ? `Immediate Salary — Complete your application (${applicationNumber})`
        : 'Immediate Salary — Complete your loan application',
      title: 'Incomplete application',
      content,
      actionLabel: 'Continue application',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        safeApp
          ? `Your loan application ${applicationNumber} is still incomplete.`
          : 'Your loan application is still incomplete.',
        'Log in to finish your application on the dashboard.',
      ],
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Incomplete application reminder email error:', error);
    return { success: false, error: error.message };
  }
};

/**
 * 🔵 Step 1: Customer Accepts Loan Offer → Video Declaration Pending
 */
const sendOfferAcceptedEmail = async (email, name, applicationNumber) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Offer accepted email to ${email} for ${applicationNumber}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Loan offer accepted')}
      ${emailGreeting(name)}
      ${emailParagraph(`Thank you for accepting the loan offer for <strong>${escapeHtml(applicationNumber)}</strong>.`)}
      ${emailActionHint('Please complete your video declaration on the dashboard to continue.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Next step: video declaration (${applicationNumber})`,
      title: 'Loan offer accepted',
      content,
      actionLabel: 'Upload video',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `Thank you for accepting the loan offer for ${applicationNumber}.`,
        'Please complete your video declaration on the dashboard.',
      ],
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) { console.error('Email Error:', error); }
};

/**
 * 🟢 Step 3a: Operation Manager Accepts Video Declaration → e-Sign Pending
 */
const sendVideoDeclarationVerifiedEmail = async (email, name, applicationNumber) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Video declaration verified email to ${email} for ${applicationNumber}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Video declaration verified')}
      ${emailGreeting(name)}
      ${emailParagraph(`Your video declaration for <strong>${escapeHtml(applicationNumber)}</strong> has been verified.`)}
      ${emailActionHint('Please complete e-sign on your dashboard to continue.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Video verified (${applicationNumber})`,
      title: 'Video declaration verified',
      content,
      actionLabel: 'Complete e-sign',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `Your video declaration for ${applicationNumber} has been verified.`,
        'Please complete e-sign on your dashboard to continue.',
      ],
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) { console.error('Email Error:', error); }
};

/**
 * 🔴 Step 3b: Operation Manager Rejects Video Declaration
 */
const sendVideoDeclarationRejectedEmail = async (email, name, applicationNumber, rejectionComment) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Video declaration rejected email to ${email} - Reason: ${rejectionComment}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Video declaration not accepted')}
      ${emailGreeting(name)}
      ${emailParagraph(`Your video for application <strong>${escapeHtml(applicationNumber)}</strong> could not be verified.`)}
      ${emailDetailTable([['Reason', escapeHtml(rejectionComment || 'Please record again in good light with clear audio.')]])}
      ${emailActionHint('Please upload a new video declaration from your dashboard.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Please re-upload video (${applicationNumber})`,
      title: 'Video declaration',
      content,
      actionLabel: 'Upload again',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `Your video for application ${applicationNumber} could not be verified.`,
        `Reason: ${rejectionComment || 'Please record again in good light with clear audio.'}`,
      ],
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) { console.error('Email Error:', error); }
};

/**
 * Selfie retake — magic link for live camera capture (passwordless)
 */
const sendSelfieRetakeEmail = async (email, name, applicationNumber, reason, retakeUrl) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Selfie retake email to ${email} — ${retakeUrl}`);
      return { success: true };
    }

    const safeReason = reason || 'Your live selfie could not be verified. Please capture a new photo in good lighting, facing the camera directly.';
    const content = `
      ${emailHeading('New selfie required')}
      ${emailGreeting(name)}
      ${emailParagraph(`We need a new live selfie for application <strong>${escapeHtml(applicationNumber)}</strong>.`)}
      ${emailDetailTable([['Reason', escapeHtml(safeReason)]])}
      ${emailActionHint('Open the link on your mobile phone to capture a new selfie. It is valid for 24 hours and does not require login.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Please submit a new selfie (${applicationNumber})`,
      title: 'New selfie required',
      content,
      actionLabel: 'Open selfie link',
      actionUrl: retakeUrl,
      plainLines: [
        `Dear ${name},`,
        `We need a new live selfie for application ${applicationNumber}.`,
        `Reason: ${safeReason}`,
      ],
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Selfie retake email Error:', error);
    throw error;
  }
};

/**
 * 🔵 Step 4: e-Sign Completed Successfully
 */
const sendEsignCompletedEmail = async (email, name, applicationNumber) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] e-Sign completed email to ${email} for ${applicationNumber}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('E-sign completed')}
      ${emailGreeting(name)}
      ${emailParagraph(`E-sign for application <strong>${escapeHtml(applicationNumber)}</strong> is complete.`)}
      ${emailParagraph('Your loan is being processed for disbursement. We will notify you when the amount is credited.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — E-sign completed (${applicationNumber})`,
      title: 'E-sign completed',
      content,
      actionLabel: 'View loan account',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `E-sign for application ${applicationNumber} is complete.`,
        'Your loan is being processed for disbursement.',
      ],
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) { console.error('Email Error:', error); }
};

/**
 * 🔵 Step 5: Loan Disbursed (with amount and processing time message)
 */
const sendLoanDisbursedEmail = async (email, name, applicationNumber, amount) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Loan disbursed email to ${email} - ₹${amount}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Loan disbursed')}
      ${emailGreeting(name)}
      ${emailParagraph(`Your loan for application <strong>${escapeHtml(applicationNumber)}</strong> has been disbursed.`)}
      ${emailDetailTable([
        ['Disbursed amount', formatInr(amount)],
        ['Status', 'Disbursed'],
      ])}
      ${emailActionHint('Open your dashboard to view repayment schedule and loan account details.')}
      ${emailNote('The amount may take 1–24 hours to reflect in your bank account.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Loan disbursed (${applicationNumber})`,
      title: 'Loan disbursed',
      content,
      actionLabel: 'View loan account',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `Your loan for application ${applicationNumber} has been disbursed for ${formatInr(amount)}.`,
      ],
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) { console.error('Email Error:', error); }
};

// ==========================================
// PAYMENT REMINDER EMAILS
// ==========================================

const REMINDER_ACTION_LABEL = 'Pay Now & Stay on Track';
const REMINDER_SIGNOFF = 'Thank you for choosing Immediate Salary. We value your relationship with us. ❤️';
const REMINDER_DISCLAIMER =
  'Please note: Future loans, re-loan availability, interest/ROI benefits and eligibility are subject to applicable terms, credit assessment and company policy.';
const REMINDER_VALUED_CUSTOMER =
  'As one of our <strong>valued customers</strong>, we appreciate your trust in Immediate Salary. We’re happy to support you whenever you need us.';
const REMINDER_PAY_HINT =
  'You can make your repayment through your loan dashboard or keep sufficient balance for auto-debit.';

const REMINDER_BENEFITS = [
  ['Save on applicable ROI/interest', ' by avoiding unnecessary delays.'],
  ['Maintain a good repayment track record', ' with Immediate Salary.'],
  ['Stay eligible for future lending opportunities', ', subject to applicable eligibility criteria.'],
  ['Enjoy a smoother re-loan experience', ' when you need financial support again, subject to approval.'],
];

const OVERDUE_BENEFITS = [
  ['Stop further penal interest', ' from adding to your outstanding amount.'],
  ['Protect your repayment track record', ' with Immediate Salary.'],
  ['Stay eligible for future lending opportunities', ', subject to applicable eligibility criteria.'],
  ['Enjoy a smoother re-loan experience', ' when you need financial support again, subject to approval.'],
];

/** Shared body for pre-due / due-today / overdue reminders (button, sign-off and disclaimer follow it) */
const buildRepaymentReminderContent = ({
  heading,
  name,
  intro,
  rows,
  extraParagraph = null,
  subheading = 'Repay on time. Keep moving forward. 🌱',
  benefitsIntro = 'Taking care of your repayment on time can help you:',
  benefits = REMINDER_BENEFITS,
  closingNote = null,
}) => `
  ${emailHeading(heading)}
  ${emailGreeting(name)}
  ${emailParagraph(intro)}
  ${emailDetailTable(rows)}
  ${extraParagraph ? emailParagraph(extraParagraph) : ''}
  ${emailSubheading(subheading)}
  ${emailParagraph(benefitsIntro)}
  ${emailBulletList(benefits)}
  ${emailParagraph(REMINDER_VALUED_CUSTOMER)}
  ${emailSubheading('One small step today can make your next borrowing journey easier.')}
  ${emailParagraph(REMINDER_PAY_HINT)}
  ${closingNote ? emailNote(closingNote) : ''}
`;

const REMINDER_AFTER_ACTION = `${emailSignoff(REMINDER_SIGNOFF)}${emailDisclaimer(REMINDER_DISCLAIMER)}`;

const buildReminderPlainLines = ({ name, intro, details, subheading, benefits, closingNote }) => [
  `Dear ${name},`,
  intro,
  details.join('\n'),
  subheading,
  benefits.map(([lead, rest]) => `- ${lead}${rest}`).join('\n'),
  REMINDER_PAY_HINT,
  closingNote,
  REMINDER_SIGNOFF,
  REMINDER_DISCLAIMER,
];

/**
 * 🔔 Pre-Due Reminder Email (3 days or 1 day before)
 * Friendly reminder before the due date
 */
const sendPreDueReminderEmail = async (email, name, applicationNumber, amount, dueDate, daysUntilDue) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Pre-due reminder email to ${email} - ₹${amount} due in ${daysUntilDue} days`);
      return { success: true };
    }

    const urgencyText = daysUntilDue === 1 ? 'tomorrow' : `in ${daysUntilDue} days`;
    const daysLabel = `${daysUntilDue} day${daysUntilDue > 1 ? 's' : ''}`;
    const ref = escapeHtml(applicationNumber);

    const content = buildRepaymentReminderContent({
      heading: 'Payment Reminder 💙',
      name,
      intro: `Just a friendly reminder that your repayment for <strong>${ref}</strong> is due <strong>${urgencyText}</strong>.`,
      rows: [
        ['Amount due', `<strong>${formatInr(amount)}</strong>`],
        ['Due date', `<strong>${escapeHtml(dueDate)}</strong>`],
        ['Days remaining', `<strong>${daysLabel}</strong>`],
      ],
    });

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Payment due ${urgencyText} (${applicationNumber})`,
      title: 'Payment reminder',
      content,
      actionLabel: REMINDER_ACTION_LABEL,
      actionUrl: DASHBOARD_URL,
      wrapperOptions: { afterAction: REMINDER_AFTER_ACTION },
      plainLines: buildReminderPlainLines({
        name,
        intro: `Just a friendly reminder that your repayment for ${applicationNumber} is due ${urgencyText}.`,
        details: [`Amount due: ${formatInr(amount)}`, `Due date: ${dueDate}`, `Days remaining: ${daysLabel}`],
        subheading: 'Repay on time. Keep moving forward.',
        benefits: REMINDER_BENEFITS,
      }),
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Pre-due reminder email Error:', error);
    throw error;
  }
};

/**
 * 🔔 Due Date Reminder Email
 * Sent on the day of payment due
 */
const sendDueDateReminderEmail = async (email, name, applicationNumber, amount, dueDate) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Due date reminder email to ${email} - ₹${amount} due today`);
      return { success: true };
    }

    const closingNote = 'Late payment may attract penal charges. If you have already paid, please ignore this message.';
    const content = buildRepaymentReminderContent({
      heading: 'Payment Due Today 💙',
      name,
      intro: `Just a friendly reminder that your repayment for <strong>${escapeHtml(applicationNumber)}</strong> is due <strong>today</strong>.`,
      rows: [
        ['Amount due', `<strong>${formatInr(amount)}</strong>`],
        ['Due date', `<strong>${escapeHtml(dueDate)} (today)</strong>`],
      ],
      closingNote,
    });

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Payment due today (${applicationNumber})`,
      title: 'Payment due today',
      content,
      actionLabel: REMINDER_ACTION_LABEL,
      actionUrl: DASHBOARD_URL,
      wrapperOptions: { afterAction: REMINDER_AFTER_ACTION },
      plainLines: buildReminderPlainLines({
        name,
        intro: `Just a friendly reminder that your repayment for ${applicationNumber} is due today.`,
        details: [`Amount due: ${formatInr(amount)}`, `Due date: ${dueDate} (today)`],
        subheading: 'Repay on time. Keep moving forward.',
        benefits: REMINDER_BENEFITS,
        closingNote,
      }),
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Due date reminder email Error:', error);
    throw error;
  }
};

/**
 * 🔴 Overdue Reminder Email
 * Sent daily for overdue payments with penalty calculation
 */
const sendOverdueReminderEmail = async (email, name, applicationNumber, principalAmount, penaltyAmount, totalDue, dueDate, daysOverdue) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Overdue reminder email to ${email} - ₹${totalDue} (${daysOverdue} days overdue)`);
      return { success: true };
    }

    const daysLabel = `${daysOverdue} day${daysOverdue > 1 ? 's' : ''}`;
    const penalNote = 'Penal charges may continue until the outstanding amount is cleared. Delayed payment can affect your credit record.';
    const closingNote = 'For payment difficulties, write to support@immediatesalary.com';
    const content = buildRepaymentReminderContent({
      heading: 'Payment Overdue',
      name,
      intro: `Your repayment for <strong>${escapeHtml(applicationNumber)}</strong> is overdue by <strong>${daysLabel}</strong>.`,
      rows: [
        ['Original due date', `<strong>${escapeHtml(dueDate)}</strong>`],
        ['Days overdue', `<strong>${daysOverdue}</strong>`],
        ['Principal', formatInr(principalAmount)],
        ['Penal interest', formatInr(penaltyAmount)],
        ['Total due', `<strong>${formatInr(totalDue)}</strong>`],
      ],
      extraParagraph: penalNote,
      subheading: 'Repay today. Keep moving forward. 🌱',
      benefitsIntro: 'Clearing your dues today can help you:',
      benefits: OVERDUE_BENEFITS,
      closingNote,
    });

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Overdue payment (${applicationNumber})`,
      title: 'Payment overdue',
      content,
      actionLabel: REMINDER_ACTION_LABEL,
      actionUrl: DASHBOARD_URL,
      wrapperOptions: { afterAction: REMINDER_AFTER_ACTION },
      plainLines: buildReminderPlainLines({
        name,
        intro: `Your repayment for ${applicationNumber} is overdue by ${daysLabel}. ${penalNote}`,
        details: [
          `Original due date: ${dueDate}`,
          `Days overdue: ${daysOverdue}`,
          `Principal: ${formatInr(principalAmount)}`,
          `Penal interest: ${formatInr(penaltyAmount)}`,
          `Total due: ${formatInr(totalDue)}`,
        ],
        subheading: 'Repay today. Keep moving forward.',
        benefits: OVERDUE_BENEFITS,
        closingNote,
      }),
      extra: { from: `Immediate Salary <${emailFrom}>` },
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Overdue reminder email Error:', error);
    throw error;
  }
};

// ==========================================
// LEGAL WARNING / RECALL NOTICE (15+ days overdue)
// ==========================================

/**
 * 🔵 Step 6: Signed Loan Documents Sent to Customer
 */
const sendSignedLoanDocumentsEmail = async (email, name, applicationNumber, signedDocumentUrl) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Signed documents email to ${email} for ${applicationNumber}`);
      return { success: true };
    }

    const content = `
      ${emailHeading('Loan agreement signed')}
      ${emailGreeting(name)}
      ${emailParagraph(`Your loan agreement for <strong>${escapeHtml(applicationNumber)}</strong> has been signed successfully.`)}
      ${emailActionHint('Download and keep a copy of your signed sanction letter and loan agreement for your records.')}
      ${emailNote('Disbursement will be processed to your registered bank account shortly.')}
    `;

    let attachments = [];
    if (signedDocumentUrl) {
      try {
        const s3Service = require('../infra/s3Service');
        const res = await s3Service.getObjectBuffer(signedDocumentUrl);
        const fileBuffer = res?.buffer || res;
        if (fileBuffer && Buffer.isBuffer(fileBuffer)) {
          attachments.push({
            filename: `Signed_Loan_Agreement_${applicationNumber}.pdf`,
            content: fileBuffer,
            contentType: res?.contentType || 'application/pdf',
          });
        }
      } catch (attachErr) {
        console.warn(`[Notification] Could not attach PDF buffer (${attachErr.message}), will send email with download link`);
      }
    }

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Signed loan documents (${applicationNumber})`,
      title: 'Loan agreement signed',
      content,
      actionLabel: 'Download documents',
      actionUrl: signedDocumentUrl,
      plainLines: [
        `Dear ${name},`,
        `Your loan agreement for ${applicationNumber} has been signed successfully.`,
        'Download and keep a copy of your signed documents for your records.',
      ],
      extra: {
        attachments,
      },
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) { console.error('Email Error:', error); }
};

/**
 * ⚖️ Legal Warning Notice Email
 * Sent to borrowers who are 15+ days overdue.
 * This is a formal demand notice warning of legal action.
 */
const sendLegalWarningNoticeEmail = async (email, name, applicationNumber, totalDue, daysOverdue, loanDetails = {}) => {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] Legal warning notice to ${email} - ₹${totalDue} overdue by ${daysOverdue} days`);
      return { success: true };
    }

    const {
      principalAmount = 0,
      disbursedAt = '',
      dueDate = '',
      penaltyAmount = 0
    } = loanDetails;

    const noticeDate = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });

    const penaltyRow =
      penaltyAmount > 0 ? [['Penalty charges', formatInr(penaltyAmount)]] : [];

    const content = `
      ${emailHeading('Legal demand notice')}
      <p style="margin:0 0 14px 0;font-size:12px;color:#666666;">Notice date: ${escapeHtml(noticeDate)} · Reference: ${escapeHtml(applicationNumber)}</p>
      ${emailGreeting(name)}
      ${emailParagraph(`This is a formal demand notice from Lendigo Microcare, operating under the Immediate Salary brand, regarding loan account <strong>${escapeHtml(applicationNumber)}</strong>.`)}
      ${emailParagraph(`Despite reminders, an outstanding amount of <strong>${formatInr(totalDue)}</strong> remains unpaid for <strong>${daysOverdue} days</strong> beyond the due date.`)}
      ${emailDetailTable([
        ['Loan account', escapeHtml(applicationNumber)],
        ['Principal amount', formatInr(principalAmount)],
        ['Total outstanding', formatInr(totalDue)],
        ['Days overdue', `${daysOverdue} days`],
        ...penaltyRow,
      ])}
      ${emailParagraph('You are requested to pay the full outstanding amount within <strong>7 days</strong> of this notice. Non-payment may result in credit bureau reporting, additional charges, and legal recovery proceedings.')}
      ${emailActionHint('Pay the outstanding amount from your loan dashboard immediately.')}
      ${emailNote('If payment is already made, email the receipt to support@immediatesalary.com. This notice is issued per RBI Fair Practices Code for NBFCs.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Legal notice for overdue loan (${applicationNumber})`,
      title: 'Legal demand notice',
      content,
      actionLabel: 'Pay now',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        `Formal demand notice for loan account ${applicationNumber}.`,
        `Outstanding amount ${formatInr(totalDue)} is unpaid for ${daysOverdue} days beyond the due date.`,
        'Please pay within 7 days of this notice.',
      ],
      extra: { from: `Immediate Salary - Legal <${emailFrom}>` },
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Legal warning notice email Error:', error);
    throw error;
  }
};

const sendLegalNoticePdf = async (email, name, applicationNumber, pdfBuffer) => {
  if (!emailTransporter) {
    throw new Error('Email delivery is unavailable because SMTP is not configured');
  }
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length < 100) {
    throw new Error('A valid legal notice PDF is required');
  }
  const safeReference = String(applicationNumber || '').replace(/[\r\n]/g, '').slice(0, 100);

  const content = `
    ${emailHeading('Loan account notice')}
    ${emailGreeting(name)}
    ${emailParagraph(`Please find the account notice for loan account <strong>${escapeHtml(safeReference)}</strong> attached.`)}
    ${emailParagraph('If you have already made a payment or need an account reconciliation, contact the lender through the official support channel in your customer account.')}
    ${emailNote('This email and attachment are intended only for the named borrower.')}
  `;
  const mailOptions = buildActionMailOptions({
    to: email,
    subject: `Lendigo Microcare — loan account notice (${safeReference})`,
    title: 'Loan account notice',
    content,
    plainLines: [
      `Dear ${name},`,
      `Please find the account notice for loan account ${safeReference} attached.`,
      'If you have already made a payment or need an account reconciliation, contact the lender through the official support channel in your customer account.',
    ],
    extra: {
      from: `Lendigo Microcare <${emailFrom || smtpUser}>`,
      attachments: [{
        filename: `Legal_Notice_${String(applicationNumber).replace(/[^a-z0-9_-]/gi, '_')}.pdf`,
        content: pdfBuffer,
        contentType: 'application/pdf',
      }],
    },
  });
  const result = await emailTransporter.sendMail(mailOptions);
  return { success: true, messageId: result.messageId || null };
};

const sendCreditPolicySms = async (mobile, message) => {
  try {
    if (!mobile) return { success: false };
    const phoneNumber = `+91${String(mobile).replace(/\D/g, '').slice(-10)}`;
    if (!twoFactorApiKey) {
      console.log(`[DEV] Credit SMS to ${phoneNumber}: ${message}`);
      return { success: true };
    }
    const addonUrl = `${twoFactorBaseUrl}/${twoFactorApiKey}/ADDON_SERVICES/SEND/TSMS`;
    const response = await _sendSmsWithRetry(
      () =>
        axios.post(
          addonUrl,
          { From: 'BEFORE', To: phoneNumber, Msg: message.slice(0, 160) },
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 }
        ),
      'CreditPolicySMS'
    );
    if (response?.data?.Status === 'Success') return { success: true };
    return { success: true };
  } catch (error) {
    console.error('Credit policy SMS error:', error.message);
    if (process.env.NODE_ENV === 'development') return { success: true };
    throw error;
  }
};

const sendCreditPolicyBlockEmail = async (email, name, message, coolOffDate, eventCode) => {
  const title =
    eventCode === 'DEFAULT'
      ? 'Account restricted — loan defaulted'
      : eventCode === 'SETTLEMENT'
        ? 'Loan closed via settlement'
        : 'New loan applications paused';

  const content = `
    ${emailHeading(title)}
    ${emailGreeting(name)}
    ${emailParagraph(escapeHtml(message))}
    ${coolOffDate ? emailDetailTable([['You may re-apply after', escapeHtml(coolOffDate)]]) : ''}
    ${emailNote('For questions, email support@immediatesalary.com')}
  `;

  const mailOptions = buildActionMailOptions({
    to: email,
    subject: `Immediate Salary — ${title}`,
    title,
    content,
    actionLabel: 'View dashboard',
    actionUrl: DASHBOARD_URL,
    plainLines: [
      `Dear ${name},`,
      message,
      coolOffDate ? `You may re-apply after ${coolOffDate}.` : null,
    ].filter(Boolean),
  });
  return _sendEmailWithRetry(mailOptions, 'CreditPolicyBlock');
};

const sendCreditPolicyCoolOffEndedEmail = async (email, name, message) => {
  const title = 'You may apply for a loan again';
  const content = `
    ${emailHeading(title)}
    ${emailGreeting(name)}
    ${emailParagraph(escapeHtml(message))}
    ${emailActionHint('Log in to your dashboard to start a new application when you are ready.')}
  `;
  const mailOptions = buildActionMailOptions({
    to: email,
    subject: 'Immediate Salary — You may apply for a loan again',
    title,
    content,
    actionLabel: 'Apply now',
    actionUrl: DASHBOARD_URL,
    plainLines: [
      `Dear ${name},`,
      message,
      'Log in to your dashboard to start a new application when you are ready.',
    ],
  });
  return _sendEmailWithRetry(mailOptions, 'CreditPolicyCoolOffEnd');
};

const sendMandateAuthorizationEmail = async (email, name, applicationNumber, authLink) => {
  try {
    if (!email || !authLink) {
      console.warn('[MandateAuthEmail] Missing email or authLink — skipped');
      return { success: false, skipped: true };
    }
    if (!emailTransporter) {
      console.log(`[DEV] Mandate auth email to ${email}: ${authLink}`);
      return { success: true, skipped: !emailTransporter };
    }

    const content = `
      ${emailHeading('Complete bank auto-debit')}
      ${emailGreeting(name)}
      ${emailParagraph(
        `Your loan application <strong>${escapeHtml(applicationNumber)}</strong> is approved. Please authorize EMI auto-debit (eNACH) with your bank to continue.`
      )}
      ${emailActionHint('This opens a secure Easebuzz eNACH page. It usually takes under 2 minutes.')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — Complete auto-debit for ${applicationNumber}`,
      title: 'Complete auto-debit',
      content,
      actionLabel: 'Authorize auto-debit',
      actionUrl: authLink,
      plainLines: [
        `Dear ${name},`,
        `Your loan application ${applicationNumber} is approved.`,
        'Please authorize EMI auto-debit (eNACH) with your bank to continue.',
      ],
    });
    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Mandate authorization email Error:', error);
    throw error;
  }
};

const sendMandateAuthorizationSms = async (mobile, applicationNumber, authLink) => {
  try {
    if (!mobile || !authLink) return { success: false, skipped: true };
    const msg = `Immediate Salary: Complete EMI auto-debit for ${applicationNumber}. Open: ${authLink}`.slice(0, 160);
    return await sendCreditPolicySms(mobile, msg);
  } catch (error) {
    console.error('Mandate authorization SMS Error:', error.message);
    return { success: false, error: error.message };
  }
};

module.exports = {
  sendWhatsAppOTP,
  sendWhatsAppTemplate,
  sendSMSOTP,
  sendEmailOTP,
  sendCreditPolicySms,
  sendCreditPolicyBlockEmail,
  sendCreditPolicyCoolOffEndedEmail,
  sendMandateAuthorizationEmail,
  sendMandateAuthorizationSms,
  sendOfficeEmailOTP,
  sendLoanApprovalEmail,
  sendDisbursementEmail,
  sendPaymentReminderSMS,
  sendLoanClosureEmail,
  sendSettlementLetterEmail,
  sendApplicationReceivedEmail,
  sendDocumentReceivedEmail,
  sendSanctionLetterEmail,
  sendEsignPendingEmail,
  sendDigiLockerLinkEmail,
  sendAaConsentLinkEmail,
  sendPaymentReceivedEmail,
  sendOfferAcceptedEmail,
  sendIncompleteApplicationReminderEmail,
  sendVideoDeclarationVerifiedEmail,
  sendVideoDeclarationRejectedEmail,
  sendSelfieRetakeEmail,
  sendEsignCompletedEmail,
  sendLoanDisbursedEmail,
  // Payment Reminder Emails
  sendPreDueReminderEmail,
  sendDueDateReminderEmail,
  sendOverdueReminderEmail,
  // Legal Notice
  sendLegalWarningNoticeEmail,
  sendLegalNoticePdf,
  sendSignedLoanDocumentsEmail,
  sendCollectionEscalationEmail
};

/**
 * 📢 Collection Escalation Email
 * Sent based on Recovery Path thresholds (4, 10, 30 days)
 */
async function sendCollectionEscalationEmail(email, name, applicationNumber, totalDue, daysOverdue, escalationType, details = {}) {
  try {
    if (!emailTransporter) {
      console.log(`[DEV] ${escalationType} email to ${email} - ₹${totalDue} overdue by ${daysOverdue} days`);
      return { success: true };
    }

    const { principalAmount, penaltyAmount, dueDate, address } = details;

    let title = '';
    let message = '';

    if (escalationType === 'AGENT_ESCALATION') {
      title = 'Recovery follow-up';
      message = 'Your account has been assigned to our recovery team for follow-up. Please clear the outstanding amount to avoid repeated calls.';
    } else if (escalationType === 'FIELD_VISIT_WARNING') {
      title = 'Field visit notice';
      message = `A field visit to your registered address (${escapeHtml(address || 'on file')}) may be scheduled to discuss repayment.`;
    } else if (escalationType === 'FINAL_LEGAL_BUREAU') {
      title = 'Final notice before legal action';
      message = 'This is a final notice before reporting the default to credit bureaus and initiating legal recovery proceedings.';
    } else {
      title = 'Payment follow-up';
      message = 'Please clear your outstanding loan amount at the earliest.';
    }

    const content = `
      ${emailHeading(title)}
      ${emailGreeting(name)}
      ${emailParagraph(message)}
      ${emailDetailTable([
        ['Application', escapeHtml(applicationNumber)],
        ['Days overdue', `${daysOverdue} days`],
        ['Total outstanding', formatInr(totalDue)],
      ])}
      ${emailActionHint('Pay now from your loan dashboard to stop further escalation.')}
      ${emailNote('For assistance, contact support@immediatesalary.com')}
    `;

    const mailOptions = buildActionMailOptions({
      to: email,
      subject: `Immediate Salary — ${title} (${applicationNumber})`,
      title,
      content,
      actionLabel: 'Pay now',
      actionUrl: DASHBOARD_URL,
      plainLines: [
        `Dear ${name},`,
        message.replace(/<[^>]+>/g, ''),
        `Application ${applicationNumber}: ${formatInr(totalDue)} outstanding, ${daysOverdue} days overdue.`,
      ],
      extra: { from: `Immediate Salary Collections <${emailFrom}>` },
    });

    await emailTransporter.sendMail(mailOptions);
    return { success: true };
  } catch (error) {
    console.error('Escalation email Error:', error);
  }
}
