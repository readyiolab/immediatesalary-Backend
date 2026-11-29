const fs = require('fs');
const path = require('path');

require('dotenv').config();

/**
 * dotenv is last-wins: a key defined twice silently resolves to the bottom one.
 * That is invisible at runtime and has already cost us once (a stray, un-commented
 * "local MySQL" block overrode the RDS host). Fail loudly instead of guessing —
 * the value below is still whatever dotenv chose, this only makes it visible.
 */
function warnOnDuplicateEnvKeys() {
  const envPath = path.resolve(process.cwd(), '.env');
  let contents;
  try {
    contents = fs.readFileSync(envPath, 'utf8');
  } catch {
    return; // No .env (container / CI injects real env vars) — nothing to check.
  }

  const seen = new Map();
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    seen.set(key, (seen.get(key) || 0) + 1);
  }

  const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([k]) => k);
  if (dupes.length) {
    console.warn(
      `⚠️  [env] Duplicate key(s) in .env: ${dupes.join(', ')}. ` +
      `dotenv keeps the LAST occurrence — earlier ones are dead config.`
    );
    for (const key of dupes) {
      const shown = /PASS|SECRET|TOKEN|KEY/i.test(key) ? '***' : process.env[key];
      console.warn(`   → ${key} resolved to: ${shown}`);
    }
  }
}

warnOnDuplicateEnvKeys();

module.exports = {
  // Server
  nodeEnv: process.env.NODE_ENV || 'development',
  port: process.env.PORT || 5000,
  loanAccountPrefix: process.env.LOAN_ACCOUNT_PREFIX || 'IR',

  // MySQL Database (RDS: set DB_SSL=true and run npm run rds:ca-bundle)
  dbHost: process.env.DB_HOST || 'localhost',
  dbPort: parseInt(process.env.DB_PORT, 10) || 3306,
  dbUser: process.env.DB_USER || 'root',
  dbPass: process.env.DB_PASS || '',
  dbName: process.env.DB_NAME || 'AarshFinconDB',
  dbSsl: process.env.DB_SSL === 'true',
  dbSslCa: process.env.DB_SSL_CA || '',


  // JWT
  jwtSecret: process.env.JWT_SECRET || (process.env.NODE_ENV === 'development' ? 'dev-secret-key-change-in-production-12345' : null),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '15m',
  totpEncryptionKey: process.env.TOTP_ENCRYPTION_KEY || process.env.ENCRYPTION_KEY || null,
  ipGeoLookupUrl: process.env.IP_GEO_LOOKUP_URL || '',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || (process.env.NODE_ENV === 'development' ? 'dev-refresh-secret-key-change-in-production-12345' : null),
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d',

  /** HMAC secret for signed document download URLs — must be set in production */
  urlSigningSecret:
    process.env.URL_SIGNING_SECRET ||
    (process.env.NODE_ENV === 'development' ? 'dev-url-signing-secret-change-in-production' : null),

  // OTP — SMS stays short; email needs longer because shared SMTP (Hostinger) → Gmail is often delayed
  otpExpiryMinutes: parseInt(process.env.OTP_EXPIRY_MINUTES) || 2,
  emailOtpExpiryMinutes: parseInt(process.env.EMAIL_OTP_EXPIRY_MINUTES) || 10,
  otpLength: parseInt(process.env.OTP_LENGTH) || 6,
  /** Customer login/register SMS OTP via 2Factor — off until production SMS is live */
  authSmsOtpEnabled: process.env.AUTH_SMS_OTP_ENABLED === 'true',
  /** Personal-email OTP on eligibility — off temporarily; set true to require Verify OTP again */
  authEmailOtpEnabled: process.env.AUTH_EMAIL_OTP_ENABLED === 'true',

  // 2Factor.in SMS API (legacy / payment-reminder fallback)
  twoFactorApiKey: process.env.TWO_FACTOR_API_KEY,
  twoFactorBaseUrl: process.env.TWO_FACTOR_BASE_URL || 'https://2factor.in/API/V1',

  // web.smsgw.in — DLT OTP (Lendigo Microcare approved template)
  smsgwUsername: process.env.SMSGW_USERNAME || '',
  smsgwPassword: process.env.SMSGW_PASSWORD || '',
  smsgwFrom: process.env.SMSGW_FROM || process.env.DLT_SMS_HEADER || 'BEFORE',
  smsgwPeId: process.env.SMSGW_PE_ID || '',
  smsgwOtpTemplateId: process.env.SMSGW_OTP_TEMPLATE_ID || '',
  smsgwBaseUrl: process.env.SMSGW_BASE_URL || 'https://web.smsgw.in/smsapi/httpapi.jsp',

  // Vextro WhatsApp Business API & Connector
  vextroBaseUrl: process.env.VEXTRO_BASE_URL || 'https://api.vextro.net/public/v1/api',
  vextroApiKey: process.env.VEXTRO_API_KEY || 'vx_da2042a1e46652013a78b59e4cfd911b9e560c2d8fc179cca8f98303d031cb44',
  vextroWhatsAppId: process.env.VEXTRO_WHATSAPP_ID || '1302614459605160',
  vextroOtpTemplate: process.env.VEXTRO_OTP_TEMPLATE || 'login_otp_copy',
  vextroOtpLanguage: process.env.VEXTRO_OTP_LANGUAGE || 'en_GB',
  vextroWhatsAppEnabled: process.env.VEXTRO_WHATSAPP_ENABLED !== 'false',
  vextroConnectorUrl: process.env.VEXTRO_CONNECTOR_URL || 'https://app.vextro.net/public/v1/connector',
  vextroConnectorId: process.env.VEXTRO_CONNECTOR_ID || '',
  vextroConnectorSecret: process.env.VEXTRO_CONNECTOR_SECRET || '',

  // Twilio (Legacy - can be removed if not needed)
  twilioSid: process.env.TWILIO_ACCOUNT_SID,
  twilioToken: process.env.TWILIO_AUTH_TOKEN,
  twilioPhone: process.env.TWILIO_PHONE_NUMBER,

  // Email
  smtpHost: process.env.SMTP_HOST,
  smtpPort: process.env.SMTP_PORT,
  smtpUser: process.env.SMTP_USER,
  smtpPass: process.env.SMTP_PASS,
  emailFrom: process.env.EMAIL_FROM,

  // AWS S3
  awsAccessKey: process.env.AWS_ACCESS_KEY,
  awsSecretKey: process.env.AWS_SECRET_KEY,
  awsRegion: process.env.AWS_REGION || 'ap-south-1',
  awsBucket: process.env.AWS_BUCKET,
  /** Signed GET URL TTL for private KYC / documents (seconds) */
  awsS3SignedUrlTtl: parseInt(process.env.AWS_S3_SIGNED_URL_TTL, 10) || 3600,
  /** Bucket owner enforced (ACLs off) is AWS default — omit ACL unless explicitly enabled */
  awsS3DisableAcl: process.env.AWS_S3_DISABLE_ACL !== 'false',
  /** Include x-amz-server-side-encryption on presigned POST (set false if bucket default encryption handles it) */
  awsS3PresignSse: process.env.AWS_S3_PRESIGN_SSE !== 'false',

  // Fraud engine — set FRAUD_ENGINE_HOLDS_ENABLED=false to score-only (no offer/disburse holds)
  fraudEngineHoldsEnabled: process.env.FRAUD_ENGINE_HOLDS_ENABLED !== 'false',

  // DigiLocker
  digilockerClientId: process.env.DIGILOCKER_CLIENT_ID,
  digilockerClientSecret: process.env.DIGILOCKER_CLIENT_SECRET,
  digilockerRedirectUri: process.env.DIGILOCKER_REDIRECT_URI,
  digilockerBaseUrl: process.env.DIGILOCKER_BASE_URL,

  // Account Aggregator (legacy Finvu — replaced by Digitap Bank Data)
  aaClientId: process.env.AA_CLIENT_ID,
  aaClientSecret: process.env.AA_CLIENT_SECRET,
  aaBaseUrl: process.env.AA_BASE_URL,
  aaMockMode: process.env.AA_MOCK_MODE === 'true',

  // Digitap Credit Analytics (CRIF) + Bank Data UI
  digitapBaseUrl:
    process.env.DIGITAP_BASE_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://svc.digitap.ai'
      : 'https://svcdemo.digitap.work'),
  digitapClientId: process.env.DIGITAP_CLIENT_ID || '',
  digitapClientSecret: process.env.DIGITAP_CLIENT_SECRET || '',
  digitapBasicAuthToken: String(process.env.DIGITAP_BASIC_AUTH_TOKEN || '').trim(),
  digitapCreditLiveEnabled: process.env.DIGITAP_CREDIT_LIVE_ENABLED === 'true',
  digitapCreditOtpField: process.env.DIGITAP_CREDIT_OTP_FIELD || '',

  // Vio (TransUnion CIBIL report) — staff-triggered; separate from Digitap CRIF
  vioApiBaseUrl:
    process.env.VIO_API_BASE_URL ||
    'https://vio-api.viotalinformatics.com/api/external/v1',
  vioApiKey: String(process.env.VIO_API_KEY || '').trim(),
  vioPollIntervalMs: parseInt(process.env.VIO_POLL_INTERVAL_MS || '2000', 10) || 2000,
  vioPollTimeoutMs: parseInt(process.env.VIO_POLL_TIMEOUT_MS || '120000', 10) || 120000,
  digitapBankDataLiveEnabled: process.env.DIGITAP_BANK_DATA_LIVE_ENABLED === 'true',
  digitapBankClientName: process.env.DIGITAP_BANK_CLIENT_NAME || '',
  digitapBankPublicKeyBase64: process.env.DIGITAP_BANK_PUBLIC_KEY_BASE64 || '',
  digitapBankReportSubtype: process.env.DIGITAP_BANK_REPORT_SUBTYPE || 'type1',
  digitapAaPeriodicEnabled: process.env.DIGITAP_AA_PERIODIC_ENABLED === 'true',
  digitapAaPeriodicFrequencyUnit: String(process.env.DIGITAP_AA_PERIODIC_FREQUENCY_UNIT || 'WEEK').toUpperCase(),
  digitapAaPeriodicFrequencyValue: parseInt(process.env.DIGITAP_AA_PERIODIC_FREQUENCY_VALUE || '1', 10) || 1,
  digitapAaPeriodicIntervalDays: parseInt(process.env.DIGITAP_AA_PERIODIC_INTERVAL_DAYS || '7', 10) || 7,
  // Production: leave empty (Digitap client default) or production AA vendor from Digitap.
  // UAT/SAAFE only: dashboard-aa-preprod — rejected at boot in production.
  digitapAaVendor: process.env.DIGITAP_AA_VENDOR || '',
  digitapMultiAa: process.env.DIGITAP_MULTI_AA === 'true',
  digitapAaConsentTemplateId: process.env.DIGITAP_AA_CONSENT_TEMPLATE_ID || '',
  digitapAaInstitutionId: process.env.DIGITAP_AA_INSTITUTION_ID || '',
  digitapBankConsentIncludePurpose: (() => {
    const v = process.env.DIGITAP_BANK_CONSENT_INCLUDE_PURPOSE;
    if (v === 'true') return true;
    if (v === 'false') return false;
    return null;
  })(),
  // Delete API uses digitap.ai hosts (not .work) + Basic Auth — see AA PDF §8
  digitapBankDeleteBaseUrl: process.env.DIGITAP_BANK_DELETE_BASE_URL || '',
  digitapCallbackUrl:
    process.env.DIGITAP_CALLBACK_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://api.lendigomicrocare.com/api/v1/credit-decision/aa/webhook'
      : `${process.env.API_PUBLIC_URL || 'http://localhost:5000'}/api/v1/credit-decision/aa/webhook`),
  digitapReturnUrl:
    process.env.DIGITAP_RETURN_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://loan.lendigomicrocare.com/dashboard?aa_txn=%s&aa_status=%s'
      : `${String(process.env.FRONTEND_URL || 'http://localhost:5173').split(',')[0].trim()}/dashboard?aa_txn=%s&aa_status=%s`),  digitapPdfAllowedHosts: (
    process.env.DIGITAP_PDF_ALLOWED_HOSTS ||
    'ca-prod-info.s3.amazonaws.com,s3.amazonaws.com,svcdemo.digitap.work,svc.digitap.ai'
  )
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean),
  digitapPdfMaxBytes: parseInt(process.env.DIGITAP_PDF_MAX_BYTES, 10) || 15 * 1024 * 1024,
  digitapCibilMaxAgeDays: parseInt(process.env.DIGITAP_CIBIL_MAX_AGE_DAYS || process.env.CIBIL_MAX_AGE_DAYS || '30', 10),
  // 102 is not billable (only 101 is) — retry with alternate identity details before settling on NTC
  digitapCrifNtcRetryEnabled: process.env.DIGITAP_CRIF_NTC_RETRY_ENABLED !== 'false',
  digitapCrifNtcMaxRetries: Math.max(0, parseInt(process.env.DIGITAP_CRIF_NTC_MAX_RETRIES || '2', 10) || 0),

  // Digitap DigiLocker (Aadhaar + PAN) — host is api.digitap.ai, not CRIF svc.digitap.ai
  digitapDigilockerLiveEnabled: process.env.DIGITAP_DIGILOCKER_LIVE_ENABLED === 'true',
  digitapDigilockerBaseUrl:
    process.env.DIGITAP_DIGILOCKER_BASE_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://api.digitap.ai'
      : 'https://apidemo.digitap.work'),
  digitapDigilockerClientId: process.env.DIGITAP_DIGILOCKER_CLIENT_ID || '',
  digitapDigilockerClientSecret: process.env.DIGITAP_DIGILOCKER_CLIENT_SECRET || '',
  digitapDigilockerWebhookUrl:
    process.env.DIGITAP_DIGILOCKER_WEBHOOK_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://api.lendigomicrocare.com/api/v1/kyc/digitap/digilocker/webhook'
      : `${process.env.API_PUBLIC_URL || 'http://localhost:5000'}/api/v1/kyc/digitap/digilocker/webhook`),
  digitapDigilockerRedirectUrl:
    process.env.DIGITAP_DIGILOCKER_REDIRECT_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://loan.lendigomicrocare.com/admin/applications'
      : `${process.env.FRONTEND_URL || 'http://localhost:5173'}/admin/applications`),
  // Never send requiredDocs unless Digitap enables PULL_ALL_DOCS AND both flags below are set.
  digitapDigilockerUseRequiredDocs: process.env.DIGITAP_DIGILOCKER_USE_REQUIRED_DOCS === 'true',
  digitapDigilockerRequiredDocs: String(process.env.DIGITAP_DIGILOCKER_REQUIRED_DOCS || '').trim(),
  digitapDigilockerHideExplanation: process.env.DIGITAP_DIGILOCKER_HIDE_EXPLANATION !== 'false',
  digitapDigilockerSendSms: process.env.DIGITAP_DIGILOCKER_SEND_SMS !== 'false',
  digitapDigilockerServiceId: parseInt(process.env.DIGITAP_DIGILOCKER_SERVICE_ID || '4', 10) || 4,
  // Only send when Digitap enabled fail-on-missing-doc at enterprise level AND env is true
  digitapDigilockerFailOnDocNotFound: process.env.DIGITAP_DIGILOCKER_FAIL_ON_DOC_NOT_FOUND === 'true',

  // Digitap Penny Drop (bank account verification) — Guide v2.2.6; uses ent_authorization
  digitapPennyLiveEnabled: process.env.DIGITAP_PENNY_LIVE_ENABLED === 'true',
  digitapPennyBaseUrl:
    process.env.DIGITAP_PENNY_BASE_URL ||
    process.env.DIGITAP_DIGILOCKER_BASE_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://api.digitap.ai'
      : 'https://apidemo.digitap.work'),
  digitapPennyClientId: process.env.DIGITAP_PENNY_CLIENT_ID || '',
  digitapPennyClientSecret: process.env.DIGITAP_PENNY_CLIENT_SECRET || '',
  digitapPennyPaymentMode: process.env.DIGITAP_PENNY_PAYMENT_MODE || 'IMPSPENNY',

  // Digitap Digi-Sign (Aadhaar e-Sign) — Guide v1.9; base includes /ent
  digitapEsignLiveEnabled: process.env.DIGITAP_ESIGN_LIVE_ENABLED === 'true',
  digitapEsignBaseUrl:
    process.env.DIGITAP_ESIGN_BASE_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://api.digitap.ai/ent'
      : 'https://apidemo.digitap.work/ent'),
  digitapEsignClientId: process.env.DIGITAP_ESIGN_CLIENT_ID || '',
  digitapEsignClientSecret: process.env.DIGITAP_ESIGN_CLIENT_SECRET || '',
  // Portal template for this enterprise; predefined 'ALL' is not enabled for us
  digitapEsignTemplateId: process.env.DIGITAP_ESIGN_TEMPLATE_ID || 'ESIG33710469',
  digitapEsignRedirectUrl:
    process.env.DIGITAP_ESIGN_REDIRECT_URL ||
    `${(process.env.FRONTEND_URL
      ? String(process.env.FRONTEND_URL).split(',')[0].trim()
      : (process.env.NODE_ENV === 'production'
        ? 'https://loan.immediatesalary.com'
        : 'http://localhost:5173'))}/dashboard?esign=success`,
  digitapEsignErrorUrl:
    process.env.DIGITAP_ESIGN_ERROR_URL ||
    `${(process.env.FRONTEND_URL
      ? String(process.env.FRONTEND_URL).split(',')[0].trim()
      : (process.env.NODE_ENV === 'production'
        ? 'https://loan.immediatesalary.com'
        : 'http://localhost:5173'))}/dashboard?esign=error`,
  digitapEsignWebhookUrl:
    process.env.DIGITAP_ESIGN_WEBHOOK_URL ||
    `${(process.env.API_PUBLIC_URL
      ? String(process.env.API_PUBLIC_URL).split(',')[0].trim()
      : (process.env.NODE_ENV === 'production'
        ? 'https://api.immediatesalary.com'
        : 'http://localhost:5000'))}/api/v1/kyc/digitap/esign/webhook`,
  digitapEsignSdkPage:
    process.env.DIGITAP_ESIGN_SDK_PAGE ||
    'https://sdk.digitap.ai/e-sign/templateesignprocess.html',

  // Digitap Face Match + Liveness (FMFL v4) — svc.digitap.ai family (same as CRIF)
  digitapFaceLiveEnabled: process.env.DIGITAP_FACE_LIVE_ENABLED === 'true',
  digitapFaceBaseUrl:
    process.env.DIGITAP_FACE_BASE_URL ||
    process.env.DIGITAP_BASE_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://svc.digitap.ai'
      : 'https://svcdemo.digitap.work'),
  digitapFaceClientId: process.env.DIGITAP_FACE_CLIENT_ID || '',
  digitapFaceClientSecret: process.env.DIGITAP_FACE_CLIENT_SECRET || '',

  // Digitap Employment Verification (UAN-Advanced V3) — /cv on svc.digitap.ai family
  digitapEmploymentLiveEnabled: process.env.DIGITAP_EMPLOYMENT_LIVE_ENABLED === 'true',
  digitapEmploymentBaseUrl: process.env.DIGITAP_EMPLOYMENT_BASE_URL || '',
  digitapEmploymentClientId: process.env.DIGITAP_EMPLOYMENT_CLIENT_ID || '',
  digitapEmploymentClientSecret: process.env.DIGITAP_EMPLOYMENT_CLIENT_SECRET || '',

  // Digitap Mobile to Name Lookup — validation host (api.digitap.ai), Basic auth
  digitapValidationBaseUrl:
    process.env.DIGITAP_VALIDATION_BASE_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://api.digitap.ai'
      : 'https://apidemo.digitap.work'),
  // PAN-Aadhaar linkage validation (separate svc host; Basic Auth)
  digitapPanAadhaarBaseUrl:
    process.env.DIGITAP_PAN_AADHAAR_BASE_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://svc.digitap.ai'
      : 'https://svcdemo.digitap.work'),

  // BRE credit decision graph
  nbfcPartnerId: process.env.NBFC_PARTNER_ID || 'LENDIGO_MICROCARE',
  breMockCibil: process.env.BRE_MOCK_CIBIL === 'true',

  // Pincode
  pincodeApiUrl: process.env.PINCODE_API_URL,

  // Rate Limit
  rateLimitWindow: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 900000,
  rateLimitMax: parseInt(process.env.RATE_LIMIT_MAX) || 100,

  // Admin
  adminEmail: process.env.ADMIN_EMAIL,
  adminPassword: process.env.ADMIN_PASSWORD,

  /** Password to view/edit BRE rules & credit policy (NBFC deploy — keep secret from partner admins) */
  brePolicyVaultPassword: process.env.BRE_POLICY_VAULT_PASSWORD || '',
  brePolicyVaultTokenTtl: process.env.BRE_POLICY_VAULT_TOKEN_TTL || '8h',

  // Redis (Upstash)
  redisUrl: process.env.UPSTASH_REDIS_REST_URL,
  redisToken: process.env.UPSTASH_REDIS_REST_TOKEN,

  // RabbitMQ
  rabbitmqUrl: process.env.RABBITMQ_URL || 'amqp://localhost:5672',

  // Payload Encryption
  payloadEncryptionKey: process.env.PAYLOAD_ENCRYPTION_KEY || (process.env.NODE_ENV === 'development' ? 'dev-payload-key-change-in-prod-secure-key-12345' : null),

  // DigiO (KYC & Sign) — e-sign / face / UAN / DigiLocker when credentials present
  digioClientId: process.env.DIGIO_CLIENT_ID,
  digioClientSecret: process.env.DIGIO_CLIENT_SECRET,
  digioBaseUrl: process.env.DIGIO_BASE_URL || 'https://api.digio.in',
  digioKycWorkflowName: process.env.DIGIO_KYC_WORKFLOW_NAME || 'DIGILOCKER_KYC',
  /** Optional Digio template_id (KTP…). When set, takes precedence over DIGIO_KYC_WORKFLOW_NAME. */
  digioKycTemplateId: String(process.env.DIGIO_KYC_TEMPLATE_ID || '').trim(),
  // HMAC secret only — if someone pastes the webhook URL here, HMAC breaks; treat as empty.
  digioWebhookSecret: (() => {
    const raw = process.env.DIGIO_WEBHOOK_SECRET;
    if (!raw) return raw;
    const trimmed = String(raw).trim();
    if (/^https?:\/\//i.test(trimmed)) {
      console.warn(
        '[config] DIGIO_WEBHOOK_SECRET looks like a URL — expected the HMAC secret, not the webhook endpoint. Ignoring so verification is skipped.'
      );
      return '';
    }
    return trimmed;
  })(),

  // Legacy DigiO mandate settings are no longer used by the eNACH flow.
  digioMandateEnabled: false,
  digioSponsorBankId: process.env.DIGIO_SPONSOR_BANK_ID || '',

  // NACH / eNACH provider — production default is Razorpay (no Easebuzz merchant keys).
  nachProvider: (process.env.NACH_PROVIDER || 'razorpay').toLowerCase(),
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
  razorpayBaseUrl: process.env.RAZORPAY_BASE_URL || 'https://api.razorpay.com/v1',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  razorpayPgEnabled: process.env.RAZORPAY_PG_ENABLED === 'true',
  // all|any|customer|empty = omit auth_type so Razorpay shows netbanking+debitcard+aadhaar
  razorpayEnachAuthType: process.env.RAZORPAY_ENACH_AUTH_TYPE || 'all',
  razorpayEnachFrontendReturnUrl:
    process.env.RAZORPAY_ENACH_FRONTEND_RETURN_URL ||
    process.env.FRONTEND_URL ||
    'https://loan.immediatesalary.com',

  // Easebuzz AutoCollect eNACH. Keep merchant secrets exclusively on the backend.
  // When NACH_PROVIDER=razorpay and no Easebuzz keys, AutoCollect stays off by default.
  easebuzzMerchantKey: process.env.EASEBUZZ_MERCHANT_KEY || process.env.EASEBUZZ_KEY || '',
  easebuzzSalt: process.env.EASEBUZZ_SALT || process.env.EASEBUZZ_MERCHANT_SALT || '',
  easebuzzAutoCollectEnabled:
    process.env.EASEBUZZ_AUTOCOLLECT_ENABLED === 'true' ||
    Boolean(
      process.env.EASEBUZZ_AUTOCOLLECT_ENABLED !== 'false' &&
      String(process.env.NACH_PROVIDER || 'razorpay').toLowerCase() !== 'razorpay' &&
      process.env.EASEBUZZ_MERCHANT_KEY &&
      (process.env.EASEBUZZ_SALT || process.env.EASEBUZZ_MERCHANT_SALT)
    ),
  easebuzzAutoCollectMockMode: process.env.EASEBUZZ_AUTOCOLLECT_MOCK_MODE === 'true',
  easebuzzAutoCollectBaseUrl: process.env.EASEBUZZ_AUTOCOLLECT_BASE_URL || 'https://api.easebuzz.in',
  easebuzzPaymentEnabled: process.env.EASEBUZZ_PAYMENT_ENABLED === 'true',
  easebuzzPaymentMockMode: process.env.EASEBUZZ_PAYMENT_MOCK_MODE === 'true',
  easebuzzPaymentBaseUrl: process.env.EASEBUZZ_PAYMENT_BASE_URL || '',
  easebuzzEasycollectBaseUrl: process.env.EASEBUZZ_EASYCOLLECT_BASE_URL || '',
  easebuzzUseEasycollectForRepayments: process.env.EASEBUZZ_USE_EASYCOLLECT !== 'false',
  easebuzzSubMerchantId: process.env.EASEBUZZ_SUB_MERCHANT_ID || '',
  easebuzzMandateSuccessUrl: process.env.EASEBUZZ_MANDATE_SUCCESS_URL || '',
  easebuzzMandateFailureUrl: process.env.EASEBUZZ_MANDATE_FAILURE_URL || '',
  easebuzzFrontendReturnUrl:
    process.env.EASEBUZZ_FRONTEND_RETURN_URL ||
    process.env.FRONTEND_URL ||
    'https://loan.immediatesalary.com',
  easebuzzAutocollectWebhookPath: '/api/v1/payment/easebuzz/autocollect/webhook',

  // Payday underwriting. Gate is off until explicitly enabled. Simulation cap is operational, not a credit threshold.
  uwStaffGateEnabled: process.env.UW_STAFF_GATE_ENABLED === 'true',
  uwSimulationMaxApps: Math.min(
    5000,
    Math.max(1, parseInt(process.env.UW_SIMULATION_MAX_APPS || '200', 10) || 200)
  ),

  // QuickEmailVerification
  quickEmailVerificationApiKey: process.env.QUICK_EMAIL_VERIFICATION_API_KEY || '',
};

// Digio e-sign / face / UAN / KYC: use Digio when credentials exist and Digitap counterpart is not live.
// Explicit DIGIO_*_LIVE_ENABLED=true also opts in (requires credentials in production — see boot check).
{
  const digioConfigured = Boolean(
    String(module.exports.digioClientId || '').trim() &&
      String(module.exports.digioClientSecret || '').trim()
  );
  module.exports.digioConfigured = digioConfigured;
  module.exports.digioEsignLiveEnabled =
    process.env.DIGIO_ESIGN_LIVE_ENABLED === 'true' ||
    (digioConfigured && !module.exports.digitapEsignLiveEnabled);
  module.exports.digioFaceLiveEnabled =
    process.env.DIGIO_FACE_LIVE_ENABLED === 'true' ||
    (digioConfigured && !module.exports.digitapFaceLiveEnabled);
  module.exports.digioUanLiveEnabled =
    process.env.DIGIO_UAN_LIVE_ENABLED === 'true' ||
    (digioConfigured && !module.exports.digitapEmploymentLiveEnabled);
  module.exports.digioKycLiveEnabled =
    process.env.DIGIO_KYC_LIVE_ENABLED === 'true' ||
    (digioConfigured && !module.exports.digitapDigilockerLiveEnabled);
}

// ==========================================
// PRODUCTION SECRETS VALIDATION (CRIT-02 fix)
// Crash at boot if critical secrets are missing or still set to dev defaults.
// ==========================================
if (module.exports.nodeEnv === 'production') {
  const requiredSecrets = [
    { key: 'jwtSecret', label: 'JWT_SECRET' },
    { key: 'jwtRefreshSecret', label: 'JWT_REFRESH_SECRET' },
    { key: 'urlSigningSecret', label: 'URL_SIGNING_SECRET' },
  ];
  for (const { key, label } of requiredSecrets) {
    const val = module.exports[key];
    if (!val || val.includes('dev-') || val.includes('change-in-prod') || val.includes('default-signing-secret')) {
      console.error(`FATAL: ${label} is missing or using a dev default in production!`);
      process.exit(1);
    }
  }

  const requiredEnvVars = [
    'ENCRYPTION_KEY', 'HMAC_SECRET', 'TWO_FACTOR_API_KEY',
    'AWS_BUCKET',
  ];
  for (const envVar of requiredEnvVars) {
    if (!process.env[envVar]) {
      console.error(`FATAL: Environment variable ${envVar} is required in production!`);
      process.exit(1);
    }
  }

  // AWS S3: allow IAM Role / EC2 Instance Profile (when static keys are omitted)
  if ((process.env.AWS_ACCESS_KEY && !process.env.AWS_SECRET_KEY) || (!process.env.AWS_ACCESS_KEY && process.env.AWS_SECRET_KEY)) {
    console.error('FATAL: Both AWS_ACCESS_KEY and AWS_SECRET_KEY must be provided if using static credentials.');
    process.exit(1);
  }

  if (module.exports.easebuzzAutoCollectEnabled && !module.exports.easebuzzAutoCollectMockMode) {
    if (!module.exports.easebuzzMerchantKey || !module.exports.easebuzzSalt) {
      console.error('FATAL: EASEBUZZ_MERCHANT_KEY and EASEBUZZ_SALT are required when Easebuzz AutoCollect is enabled!');
      process.exit(1);
    }
  }

  if (module.exports.easebuzzPaymentEnabled && (!module.exports.easebuzzMerchantKey || !module.exports.easebuzzSalt)) {
    console.error('FATAL: EASEBUZZ_MERCHANT_KEY and EASEBUZZ_SALT are required when Easebuzz Payment Gateway is enabled!');
    process.exit(1);
  }

  if (module.exports.digitapCreditLiveEnabled) {
    if (!module.exports.digitapClientId || !module.exports.digitapClientSecret) {
      console.error('FATAL: DIGITAP_CLIENT_ID and DIGITAP_CLIENT_SECRET are required when DIGITAP_CREDIT_LIVE_ENABLED=true!');
      process.exit(1);
    }
  }
  if (module.exports.digitapBankDataLiveEnabled) {
    const { resolveBankAuthMode, hasBankAuthCredentials } = require('../services/digitap/digitapAaMode');
    if (!hasBankAuthCredentials(resolveBankAuthMode())) {
      console.error(
        'FATAL: Bank Data live requires signature creds (DIGITAP_BANK_CLIENT_NAME + DIGITAP_BANK_PUBLIC_KEY_BASE64) or header auth ((DIGITAP_BANK_CLIENT_NAME or DIGITAP_CLIENT_ID) + DIGITAP_CLIENT_SECRET)!'
      );
      process.exit(1);
    }
  }
  if (module.exports.digitapDigilockerLiveEnabled) {
    const dlId =
      module.exports.digitapDigilockerClientId || module.exports.digitapClientId;
    const dlSecret =
      module.exports.digitapDigilockerClientSecret || module.exports.digitapClientSecret;
    if (!dlId || !dlSecret) {
      console.error(
        'FATAL: DIGITAP_DIGILOCKER_CLIENT_ID/SECRET (or DIGITAP_CLIENT_ID/SECRET) required when DIGITAP_DIGILOCKER_LIVE_ENABLED=true!'
      );
      process.exit(1);
    }
  }
  if (module.exports.digitapPennyLiveEnabled) {
    const pennyId =
      module.exports.digitapPennyClientId ||
      module.exports.digitapDigilockerClientId ||
      module.exports.digitapClientId;
    const pennySecret =
      module.exports.digitapPennyClientSecret ||
      module.exports.digitapDigilockerClientSecret ||
      module.exports.digitapClientSecret;
    if (!pennyId || !pennySecret) {
      console.error(
        'FATAL: DIGITAP_PENNY_CLIENT_ID/SECRET (or DigiLocker / DIGITAP_CLIENT_ID/SECRET) required when DIGITAP_PENNY_LIVE_ENABLED=true!'
      );
      process.exit(1);
    }
  }
  if (module.exports.digitapEsignLiveEnabled) {
    const esignId =
      module.exports.digitapEsignClientId ||
      module.exports.digitapDigilockerClientId ||
      module.exports.digitapClientId;
    const esignSecret =
      module.exports.digitapEsignClientSecret ||
      module.exports.digitapDigilockerClientSecret ||
      module.exports.digitapClientSecret;
    if (!esignId || !esignSecret) {
      console.error(
        'FATAL: DIGITAP_ESIGN_CLIENT_ID/SECRET (or DigiLocker / DIGITAP_CLIENT_ID/SECRET) required when DIGITAP_ESIGN_LIVE_ENABLED=true!'
      );
      process.exit(1);
    }
  }
  if (module.exports.digitapFaceLiveEnabled) {
    const faceId = module.exports.digitapFaceClientId || module.exports.digitapClientId;
    const faceSecret = module.exports.digitapFaceClientSecret || module.exports.digitapClientSecret;
    if (!faceId || !faceSecret) {
      console.error(
        'FATAL: DIGITAP_FACE_CLIENT_ID/SECRET (or DIGITAP_CLIENT_ID/SECRET) required when DIGITAP_FACE_LIVE_ENABLED=true!'
      );
      process.exit(1);
    }
  }
  if (module.exports.digitapEmploymentLiveEnabled) {
    const empId = module.exports.digitapEmploymentClientId || module.exports.digitapClientId;
    const empSecret = module.exports.digitapEmploymentClientSecret || module.exports.digitapClientSecret;
    if (!empId || !empSecret) {
      console.error(
        'FATAL: DIGITAP_EMPLOYMENT_CLIENT_ID/SECRET (or DIGITAP_CLIENT_ID/SECRET) required when DIGITAP_EMPLOYMENT_LIVE_ENABLED=true!'
      );
      process.exit(1);
    }
  }

  if (process.env.DIGIO_ESIGN_LIVE_ENABLED === 'true' && !module.exports.digioConfigured) {
    console.error(
      'FATAL: DIGIO_ESIGN_LIVE_ENABLED=true requires DIGIO_CLIENT_ID and DIGIO_CLIENT_SECRET!'
    );
    process.exit(1);
  }
  if (process.env.DIGIO_FACE_LIVE_ENABLED === 'true' && !module.exports.digioConfigured) {
    console.error(
      'FATAL: DIGIO_FACE_LIVE_ENABLED=true requires DIGIO_CLIENT_ID and DIGIO_CLIENT_SECRET!'
    );
    process.exit(1);
  }
  if (process.env.DIGIO_UAN_LIVE_ENABLED === 'true' && !module.exports.digioConfigured) {
    console.error(
      'FATAL: DIGIO_UAN_LIVE_ENABLED=true requires DIGIO_CLIENT_ID and DIGIO_CLIENT_SECRET!'
    );
    process.exit(1);
  }
  if (process.env.DIGIO_KYC_LIVE_ENABLED === 'true' && !module.exports.digioConfigured) {
    console.error(
      'FATAL: DIGIO_KYC_LIVE_ENABLED=true requires DIGIO_CLIENT_ID and DIGIO_CLIENT_SECRET!'
    );
    process.exit(1);
  }

  const { assertProductionDigitapAaConfig } = require('../services/digitap/digitapAaMode');
  assertProductionDigitapAaConfig();

  // Razorpay: warn at boot (API calls throw via assertReady). Do not crash boot when keys are empty.
  if (
    module.exports.razorpayPgEnabled ||
    String(module.exports.nachProvider || '').toLowerCase() === 'razorpay'
  ) {
    if (!module.exports.razorpayKeyId || !module.exports.razorpayKeySecret) {
      console.warn(
        '⚠️  Razorpay keys missing (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET). ' +
          'eNACH and Pay Now API calls will return 503 until configured.'
      );
    }
  }

  console.log('✅ Production secrets validation passed');
} else if (
  module.exports.razorpayPgEnabled ||
  String(module.exports.nachProvider || '').toLowerCase() === 'razorpay'
) {
  if (!module.exports.razorpayKeyId || !module.exports.razorpayKeySecret) {
    console.warn(
      '⚠️  Razorpay keys missing (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET). ' +
        'eNACH and Pay Now API calls will return 503 until configured.'
    );
  }
}
