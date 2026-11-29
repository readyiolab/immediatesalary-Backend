/**
 * TRAI DLT-aligned SMS copy for Immediate Salary / Lendigo Microcare.
 * Live Msg text must match DLT-approved templates character-for-character
 * (variables filled in place of {#var#}). See docs/DLT_SMS_TEMPLATES.md.
 *
 * PE Id: 1701160377744344676 · OTP template id: 1777179542956173348
 * Sender ID (SMSGW_FROM): AARSFL
 */

const DLT_SMS_HEADER = process.env.SMSGW_FROM || process.env.DLT_SMS_HEADER || 'AARSFL';

/**
 * Approved DLT OTP template from web.smsgw.in Quick SMS panel.
 * Portal uses {#var#} for the OTP slot. Keep the blank line before Regards.
 */
const DLT_OTP_TEMPLATE = [
  'Dear Customer, Your OTP for LENDIGO MICROCARE account verification is {#var#}. This OTP is valid for 2 minutes. Please do not share it with anyone.',
  '',
  'Regards,',
  'LENDIGO MICROCARE',
].join('\n');

/** DLT template (Transactional / Service Implicit) — paste into portal as-is */
const DLT_PAYMENT_REMINDER_TEMPLATE =
  'Immediate Salary Reminder: Your payment of Rs {#var#} is due on {#var#}. Pay now to avoid late fees. {#var#}';

const buildOtpSms = (otp) =>
  [
    `Dear Customer, Your OTP for LENDIGO MICROCARE account verification is ${otp}. This OTP is valid for 2 minutes. Please do not share it with anyone.`,
    '',
    'Regards,',
    'LENDIGO MICROCARE',
  ].join('\n');

const buildPaymentReminderSms = (amount, dueDate, payUrl) =>
  `Immediate Salary Reminder: Your payment of Rs ${amount} is due on ${dueDate}. Pay now to avoid late fees. ${payUrl}`;

module.exports = {
  DLT_SMS_HEADER,
  DLT_OTP_TEMPLATE,
  DLT_PAYMENT_REMINDER_TEMPLATE,
  buildOtpSms,
  buildPaymentReminderSms,
};
