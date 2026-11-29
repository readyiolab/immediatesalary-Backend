/**
 * Queue & Exchange Constants for RabbitMQ
 * Central definition of all queues, exchanges, and routing keys
 */

// Exchange names
const EXCHANGES = {
  MAIN: 'lendigo.direct',       // Primary exchange for all business events
  DLX: 'lendigo.dlx'            // Dead-letter exchange for failed messages
};

// Queue names
const QUEUES = {
  NOTIFICATION_EMAIL: 'notification.email',
  NOTIFICATION_SMS: 'notification.sms',
  AUDIT_EVENTS: 'audit.events',
  ESIGN_TASK: 'esign.task',
  BANK_ANALYSIS_TASK: 'bank.analysis.task',
  BULK_PUNCH: 'bulk.punch',
  DOCUMENT_ZIP: 'document.zip',
  DEAD_LETTER: 'dead_letter'
};

// Routing keys (used to route messages from exchange to queue)
const ROUTING_KEYS = {
  EMAIL: 'notification.email',
  SMS: 'notification.sms',
  EVENT: 'audit.events',
  ESIGN_INITIATE: 'esign.initiate',
  BANK_ANALYSIS: 'bank.analysis',
  BULK_PUNCH: 'bulk.punch',
  DOCUMENT_ZIP: 'document.zip',
  DLQ: 'dead_letter'
};

// Message types (for workers to dispatch to the correct handler)
const MESSAGE_TYPES = {
  // Esign types
  ESIGN_INITIATE: 'esign_initiate',

  // Bank analysis types
  BANK_STATEMENT_ANALYSIS: 'bank_statement_analysis',
  CIBIL_REPORT_FETCH: 'cibil_report_fetch',
  ELIGIBILITY_REASSESS: 'eligibility_reassess',

  // Email types
  SANCTION_LETTER: 'sanction_letter',
  LOAN_APPROVAL: 'loan_approval',
  DISBURSEMENT: 'disbursement',
  OFFER_EMAIL: 'offer_email',
  OFFER_ACCEPTED: 'offer_accepted',
  APPLICATION_RECEIVED: 'application_received',
  ESIGN_PENDING: 'esign_pending',
  ESIGN_COMPLETED: 'esign_completed',
  VIDEO_VERIFIED: 'video_verified',
  VIDEO_REJECTED: 'video_rejected',
  LOAN_DISBURSED: 'loan_disbursed',
  LOAN_CLOSURE: 'loan_closure',
  PAYMENT_RECEIVED: 'payment_received',
  PRE_DUE_REMINDER: 'pre_due_reminder',
  DUE_DATE_REMINDER: 'due_date_reminder',
  OVERDUE_REMINDER: 'overdue_reminder',
  LEGAL_WARNING: 'legal_warning',
  EMAIL_OTP: 'email_otp',
  SELFIE_RETAKE: 'selfie_retake',

  // SMS types
  SMS_OTP: 'sms_otp',
  PAYMENT_REMINDER_SMS: 'payment_reminder_sms',

  // Event types
  AUDIT_EVENT: 'audit_event',

  BULK_PUNCH_CHUNK: 'bulk_punch_chunk',

  DOCUMENT_ZIP: 'document_zip'
};

const parseEnvNumber = (key, fallback) => {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};

// Retry configuration (env-backed; workers use calculateDelay for jittered backoff)
const RETRY_CONFIG = {
  MAX_RETRIES: parseEnvNumber('QUEUE_MAX_RETRIES', 3),
  RETRY_DELAY_MS: parseEnvNumber('QUEUE_RETRY_BASE_DELAY_MS', 5000),
  RETRY_MAX_DELAY_MS: parseEnvNumber('QUEUE_RETRY_MAX_DELAY_MS', 60000),
  RETRY_JITTER: parseEnvNumber('QUEUE_RETRY_JITTER', 0.3),
  RETRY_FACTOR: parseEnvNumber('QUEUE_RETRY_FACTOR', 2),
  PREFETCH_COUNT: parseEnvNumber('QUEUE_PREFETCH_COUNT', 5),
};

module.exports = {
  EXCHANGES,
  QUEUES,
  ROUTING_KEYS,
  MESSAGE_TYPES,
  RETRY_CONFIG
};
