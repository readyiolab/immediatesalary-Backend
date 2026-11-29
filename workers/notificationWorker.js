const { MESSAGE_TYPES, QUEUES } = require('../config/queues');
const rabbitmq = require('../config/rabbitmq');

// Import existing notification services
const notificationService = require('../services/notification/notificationService');

// getOfferService removed to avoid circular dependency since we now use notificationService directly

/**
 * Process an email notification message
 * @param {Object} message - Parsed message { type, payload, createdAt }
 */
async function processEmailNotification(message) {
  const { type, payload } = message;

  console.log(`[NotificationWorker] Processing email: ${type}`);

  switch (type) {
    case MESSAGE_TYPES.SANCTION_LETTER:
      await notificationService.sendSanctionLetterEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.amount,
        payload.sanctionUrl,
        payload.loanDetails
      );
      break;

    case MESSAGE_TYPES.LOAN_APPROVAL:
      await notificationService.sendLoanApprovalEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.amount,
        payload.tenureMonths,
        payload.interestRate
      );
      break;

    case MESSAGE_TYPES.DISBURSEMENT:
      await notificationService.sendDisbursementEmail(
        payload.userEmail,
        payload.userName,
        payload.amount,
        payload.accountNumber
      );
      break;

    case MESSAGE_TYPES.LOAN_DISBURSED:
      await notificationService.sendLoanDisbursedEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.amount
      );
      break;

    case MESSAGE_TYPES.OFFER_EMAIL:
      await notificationService.sendSanctionLetterEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.approvedAmount,
        `${process.env.FRONTEND_URL || 'https://loan.immediatesalary.com'}/dashboard`,
        {
          processingFee: payload.processingFee,
          platformFee: payload.platformFee,
          kycVerificationFee: payload.kycVerificationFee,
          convenienceCharges: payload.convenienceCharges,
          gst: payload.gst,
          totalFees: payload.totalFees,
          totalDeductible: payload.totalDeductions ?? payload.totalFees,
          netDisbursedAmount: payload.disbursementAmount,
          dailyInterestRate: payload.interestRate,
          tenorDays: payload.tenureDays,
          totalRepayable: payload.totalRepayment,
          repaymentDate: payload.repaymentDate,
          loanAccountNumber: payload.loanAccountNumber || null,
        }
      );
      break;

    case MESSAGE_TYPES.OFFER_ACCEPTED:
      await notificationService.sendOfferAcceptedEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber
      );
      break;

    case MESSAGE_TYPES.APPLICATION_RECEIVED:
      await notificationService.sendApplicationReceivedEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber
      );
      break;

    case MESSAGE_TYPES.ESIGN_PENDING:
      await notificationService.sendEsignPendingEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber
      );
      break;

    case MESSAGE_TYPES.ESIGN_COMPLETED:
      await notificationService.sendEsignCompletedEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber
      );
      break;

    case MESSAGE_TYPES.VIDEO_VERIFIED:
      await notificationService.sendVideoDeclarationVerifiedEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber
      );
      break;

    case MESSAGE_TYPES.VIDEO_REJECTED:
      await notificationService.sendVideoDeclarationRejectedEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.rejectionComment
      );
      break;

    case MESSAGE_TYPES.SELFIE_RETAKE:
      await notificationService.sendSelfieRetakeEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.reason,
        payload.retakeUrl
      );
      break;

    case MESSAGE_TYPES.LOAN_CLOSURE:
      await notificationService.sendLoanClosureEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.amount,
        payload.nocUrl
      );
      break;

    case MESSAGE_TYPES.PAYMENT_RECEIVED:
      await notificationService.sendPaymentReceivedEmail(
        payload.userEmail,
        payload.userName,
        payload.amount,
        payload.emiNumber
      );
      break;

    case MESSAGE_TYPES.PRE_DUE_REMINDER:
      await notificationService.sendPreDueReminderEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.amount,
        payload.dueDate,
        payload.daysUntilDue
      );
      break;

    case MESSAGE_TYPES.DUE_DATE_REMINDER:
      await notificationService.sendDueDateReminderEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.amount,
        payload.dueDate
      );
      break;

    case MESSAGE_TYPES.OVERDUE_REMINDER:
      await notificationService.sendOverdueReminderEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.principalAmount,
        payload.penaltyAmount,
        payload.totalDue,
        payload.dueDate,
        payload.daysOverdue
      );
      break;

    case MESSAGE_TYPES.LEGAL_WARNING:
      await notificationService.sendLegalWarningNoticeEmail(
        payload.userEmail,
        payload.userName,
        payload.applicationNumber,
        payload.totalDue,
        payload.daysOverdue,
        payload.details
      );
      break;

    case MESSAGE_TYPES.EMAIL_OTP:
      await notificationService.sendEmailOTP(
        payload.email,
        payload.otp
      );
      break;

    default:
      console.warn(`[NotificationWorker] Unknown email type: ${type}`);
  }

  console.log(`[NotificationWorker] ✅ Email processed: ${type}`);
}

/**
 * Process an SMS notification message
 * @param {Object} message - Parsed message { type, payload, createdAt }
 */
async function processSMSNotification(message) {
  const { type, payload } = message;

  console.log(`[NotificationWorker] Processing SMS: ${type}`);

  switch (type) {
    case MESSAGE_TYPES.SMS_OTP:
      await notificationService.sendSMSOTP(payload.mobile, payload.otp);
      break;

    case MESSAGE_TYPES.PAYMENT_REMINDER_SMS:
      await notificationService.sendPaymentReminderSMS(
        payload.mobile,
        payload.amount,
        payload.dueDate
      );
      break;

    default:
      console.warn(`[NotificationWorker] Unknown SMS type: ${type}`);
  }

  console.log(`[NotificationWorker] ✅ SMS processed: ${type}`);
}

/**
 * Start Notification Worker
 */
async function startNotificationWorker() {
  try {
    const channel = await rabbitmq.connect();
    if (!channel) {
      console.error('[NotificationWorker] Failed to initialize RabbitMQ connection');
      return;
    }

    console.log(`[*] Notification Worker listening on ${QUEUES.NOTIFICATION_EMAIL} and ${QUEUES.NOTIFICATION_SMS}`);

    // Consume Email Queue
    channel.consume(QUEUES.NOTIFICATION_EMAIL, async (msg) => {
      if (!msg) return;
      try {
        const message = JSON.parse(msg.content.toString());
        await processEmailNotification(message);
        channel.ack(msg);
      } catch (err) {
        console.error('[NotificationWorker] Email processing error:', err.message);
        channel.nack(msg, false, false);
      }
    });

    // Consume SMS Queue
    channel.consume(QUEUES.NOTIFICATION_SMS, async (msg) => {
      if (!msg) return;
      try {
        const message = JSON.parse(msg.content.toString());
        await processSMSNotification(message);
        channel.ack(msg);
      } catch (err) {
        console.error('[NotificationWorker] SMS processing error:', err.message);
        channel.nack(msg, false, false);
      }
    });

  } catch (error) {
    console.error('[NotificationWorker] Runtime Error:', error);
  }
}

// Start if run directly
if (require.main === module) {
  startNotificationWorker();
}

module.exports = { startNotificationWorker, processEmailNotification, processSMSNotification };

