require('dotenv').config();
// triggering second restart
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const path = require('path');
const { apiLimiter } = require('./middleware/rateLimiter');
const redis = require('./utils/infra/redis');

const { port, nodeEnv } = require('./config/dotenvConfig');
const db = require('./config/database');
const rabbitmq = require('./config/rabbitmq');
const { xss } = require('express-xss-sanitizer');
const trackUserActivity = require('./middleware/activityMiddleware');
const idempotencyMiddleware = require('./middleware/idempotencyMiddleware');
const socket = require('./utils/infra/socket');

// Import routes from modules
const authRoutes = require('./modules/auth/routes/authRoutes');
const loanRoutes = require('./modules/loan/routes/loanRoutes');
const kycRoutes = require('./modules/kyc/routes/kycRoutes');
const documentRoutes = require('./modules/document/routes/documentRoutes');
const adminRoutes = require('./modules/admin/routes/adminRoutes');
const utilityRoutes = require('./modules/utility/routes/utilityRoutes');
const breRoutes = require('./modules/bre/routes/breRoutes');
const creditDecisionRoutes = require('./modules/credit-decision/routes/creditDecisionRoutes');
let underwritingRoutes;
try {
  underwritingRoutes = require('./modules/underwriting/routes/underwritingRoutes');
} catch (err) {
  console.error('[UW] Underwriting routes failed to load. The rest of the API will keep running.', err.message);
  underwritingRoutes = express.Router();
  underwritingRoutes.use((req, res) => {
    res.status(503).json({ status: 0, message: 'Underwriting is unavailable' });
  });
}
const collectionRoutes = require('./modules/collection/routes/collectionRoutes');
const uploadRoutes = require('./modules/upload/routes/uploadRoutes');
const cibilRoutes = require('./modules/cibil/routes/cibilRoutes');
const misRoutes = require('./modules/mis/routes/misRoutes');


// Initialize express app
const app = express();

// Trace ID Middleware (Control Plane)
const crypto = require('crypto');
app.use((req, res, next) => {
  const traceId = req.headers['x-trace-id'] || req.headers['x-request-id'] || crypto.randomUUID();
  req.traceId = traceId;
  res.setHeader('x-trace-id', traceId);
  next();
});

// Trust proxy (for rate limiting behind reverse proxy)
app.set('trust proxy', 1);

// Security middleware with restrictive Content Security Policy (CSP)
app.use(helmet());
app.use(helmet.contentSecurityPolicy({
  directives: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com", "https://*.digio.in", "https://checkout.razorpay.com"],
    styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    fontSrc: ["'self'", "https://fonts.gstatic.com"],
    imgSrc: ["'self'", "data:", "https://*.amazonaws.com", "https://res.cloudinary.com", "https://*.digio.in"],
    connectSrc: ["'self'", "wss://*", "https://*.digio.in", "https://api.immediatesalary.com", "https://api.instantrupiya.com", "https://api.lendigomicrocare.com", "https://api.razorpay.com", "https://checkout.razorpay.com"],
    frameSrc: ["'self'", "https://*.digio.in", "https://api.razorpay.com", "https://checkout.razorpay.com"],
    formAction: ["'self'", "https://api.easebuzz.in", "https://*.easebuzz.in", "https://pay.easebuzz.in", "https://testpay.easebuzz.in", "https://*.digio.in", "https://api.razorpay.com", "https://checkout.razorpay.com"],
    objectSrc: ["'none'"],
    upgradeInsecureRequests: [],
  },
}));

// Compression for faster responses (gzip + brotli when client accepts `br`)
app.use(compression({
  filter: (req, res) => {
    if (
      req.headers['x-no-compression'] ||
      req.path.includes('/download-all/') ||
      req.path.endsWith('/file')
    ) {
      return false;
    }
    return compression.filter(req, res);
  },
}));

// CORS configuration
// Allowed origins list (shared by CORS + CSRF)
const ALLOWED_ORIGINS = [
  process.env.FRONTEND_URL,
  'https://loan.immediatesalary.com',
  'https://immediatesalary.com',
  'https://www.immediatesalary.com',
  'https://api.immediatesalary.com',
  // Legacy InstantRupiya hosts kept for cutover / existing sessions
  'https://loan.instantrupiya.com',
  'https://instantrupiya.com',
  'https://www.instantrupiya.com',
  'https://api.instantrupiya.com',
  'https://lendigomicrocare.com',
  'https://www.lendigomicrocare.com',
  'https://loan.lendigomicrocare.com',
  'https://api.lendigomicrocare.com',
  // Easebuzz Payment Gateway & Mandate origins
  'https://api.easebuzz.in',
  'https://pay.easebuzz.in',
  'https://testpay.easebuzz.in',
  'https://wire.easebuzz.in',
  'https://easebuzz.in',
  'https://www.easebuzz.in',
  // Digitap KYC & E-Sign origins
  'https://api.digitap.ai',
  'https://apidemo.digitap.work',
  'https://svc.digitap.ai',
  'https://api.razorpay.com',
  'https://checkout.razorpay.com',
].filter(Boolean);

function isAllowedOrigin(origin) {
  if (!origin) return true; // Server-to-server or tools without origin header
  if (nodeEnv === 'development') return true;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'easebuzz.in' || host.endsWith('.easebuzz.in') ||
      host === 'digitap.ai' || host.endsWith('.digitap.ai') ||
      host === 'digitap.work' || host.endsWith('.digitap.work') ||
      host === 'immediatesalary.com' || host.endsWith('.immediatesalary.com') ||
      host === 'instantrupiya.com' || host.endsWith('.instantrupiya.com') ||
      host === 'lendigomicrocare.com' || host.endsWith('.lendigomicrocare.com') ||
      host === 'razorpay.com' || host.endsWith('.razorpay.com')
    ) {
      return true;
    }
  } catch {
    /* invalid origin url */
  }
  return false;
}

const corsOptions = {
  origin: function (origin, callback) {
    if (isAllowedOrigin(origin)) {
      callback(null, true);
    } else {
      console.warn(`[CORS] Rejected origin: ${origin}`);
      callback(new Error('Not allowed by CORS'));
    }
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Requested-With',
    'X-Encrypted-Payload',
    'Idempotency-Key',
    'X-Idempotency-Key',
    'X-BRE-Policy-Vault',
    'Accept',
    'Cache-Control',
  ],
  credentials: true, // Allow cookies to be sent - CRITICAL for HTTP-only cookies
  exposedHeaders: [
    'Set-Cookie',
    'X-Cache',
    'Server-Timing',
    'X-Phase-Timing',
    'Content-Disposition',
    'Content-Length'
  ]
};

app.use(cors(corsOptions));

// Cookie parser (must be before routes)
app.use(cookieParser());

// Rate limit early — before body decrypt/XSS/idempotency (saves 50–150ms on blocked/heavy paths)
app.use('/api/', apiLimiter);

// CSRF Option 1A: when auth cookies are present, require Origin or Referer on allowlist
const { createCsrfMiddleware } = require('./middleware/csrfProtection');
app.use(createCsrfMiddleware({ nodeEnv, isAllowedOrigin }));

// Body parser — MED-04 fix: reduced default limit (file metadata only, uploads use multer)
app.use(express.json({
  limit: '1mb',
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Data Sanitization
app.use(xss());

// Idempotency (must be after sanitization and before routes)
app.use(idempotencyMiddleware);

// Logging
if (nodeEnv === 'development') {
  app.use(morgan('dev'));
} else {
  app.use(morgan('combined'));
}

// Track User Activity (must be after auth session is established if using cookies,
// but since it's global, it will check for req.user itself)
app.use(trackUserActivity);

// CRIT-08 fix: Removed express.static('/uploads') — all documents served via authenticated S3 signed URLs

// API Routes
const API_VERSION = '/api/v1';

app.use(`${API_VERSION}/auth`, authRoutes);
app.use(`${API_VERSION}/loan`, loanRoutes);
app.use(`${API_VERSION}/kyc`, kycRoutes);
app.use(`${API_VERSION}/documents`, documentRoutes);

// Item 8: optional admin network allowlist (ADMIN_IP_ALLOWLIST CIDRs)
const { adminIpAllowlistMiddleware } = require('./middleware/adminIpAllowlist');
app.use(`${API_VERSION}/admin`, adminIpAllowlistMiddleware);
app.use(`${API_VERSION}/admin`, adminRoutes);
app.use(`${API_VERSION}/admin/collection`, adminIpAllowlistMiddleware, collectionRoutes);
app.use(`${API_VERSION}/admin/mis`, adminIpAllowlistMiddleware, misRoutes);
app.use(`${API_VERSION}/utility`, utilityRoutes);
app.use(`${API_VERSION}/bre`, breRoutes);
app.use(`${API_VERSION}/credit-decision`, creditDecisionRoutes);
app.use(`${API_VERSION}/underwriting`, underwritingRoutes);
app.use(`${API_VERSION}/loan-applications`, require('./modules/credit-decision/routes/eligibilityRoutes'));
app.use(`${API_VERSION}/upload`, uploadRoutes);
app.use(`${API_VERSION}/cibil`, cibilRoutes);
app.use(`${API_VERSION}/payment`, require('./modules/payment/routes/paymentRoutes'));
app.use(`${API_VERSION}/public/document-requests`, require('./modules/document/routes/publicDocumentRoutes'));
app.use(`${API_VERSION}/public/video-declaration`, require('./modules/loan/routes/publicVideoDeclarationRoutes'));
app.use(`${API_VERSION}/public/share`, require('./modules/admin/routes/publicShareRoutes'));
app.use(`${API_VERSION}/public/referral`, require('./modules/admin/routes/publicReferralRoutes'));
app.use(`${API_VERSION}/public/repayment`, require('./modules/public-repayment/routes/publicRepaymentRoutes'));

// Root route — LOW-08 fix: minimal info in production
app.get('/', (req, res) => {
  res.json({
    status: 1,
    message: 'Lendigo Microcare API',
    ...(nodeEnv === 'development' && { version: '1.0.0', documentation: '/api/v1/docs' })
  });
});

// Health check — covers MySQL, Redis, and RabbitMQ
// LOW-05 fix: Don't expose internal details (pool size, host, error messages) in production
app.get('/health', async (req, res) => {
  try {
    // Three independent probes over the network — run them concurrently so the
    // endpoint costs the slowest check rather than their sum.
    const [mysqlHealth, redisHealth, rabbitmqHealth] = await Promise.all([
      db.healthCheck().catch(() => ({ status: 'error' })),
      redis
        .ping()
        .then((r) => (r === 'PONG' ? { status: 'healthy' } : { status: 'unhealthy' }))
        .catch((err) => ({ status: 'unhealthy', error: err.message })),
      rabbitmq.healthCheck().catch(() => ({ status: 'unhealthy', error: 'Health check failed' })),
    ]);

    const allHealthy = mysqlHealth?.status !== 'error' && redisHealth.status === 'healthy';

    const isDev = nodeEnv === 'development';
    res.status(allHealthy ? 200 : 503).json({
      status: allHealthy ? 1 : 0,
      mysql: isDev ? mysqlHealth : { status: mysqlHealth?.status === 'error' ? 'error' : 'ok' },
      redis: isDev ? redisHealth : { status: redisHealth.status },
      rabbitmq: isDev ? rabbitmqHealth : { status: rabbitmqHealth?.status },
      uptime: process.uptime(),
    });
  } catch (err) {
    res.status(503).json({ status: 0, message: err.message });
  }
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    status: 0,
    message: 'Route not found'
  });
});

// Global error handler
app.use((err, req, res, next) => {
  // HIGH-07 fix: Only set CORS headers for validated origins (not arbitrary requester)
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }

  console.error('Global Error:', err);

  // Multer errors
  if (err.code === 'LIMIT_FILE_SIZE') {
    const isGenericUpload = (req.originalUrl || req.path || '').includes('/upload/file');
    return res.status(400).json({
      status: 0,
      message: isGenericUpload
        ? 'File too large. Maximum size is 100 MB for uploads via /upload/file.'
        : 'File too large. Check the limit for this document type (typically 5–15 MB, up to 100 MB for video).',
    });
  }

  // fileFilter rejections (multer) — e.g. "Only PDF, JPG, JPEG, PNG files allowed"
  const filterMsg = typeof err.message === 'string' ? err.message : '';
  if (
    filterMsg.includes('Invalid file type') ||
    /^Only .+ (files?|video files?) allowed$/i.test(filterMsg)
  ) {
    return res.status(400).json({
      status: 0,
      message: filterMsg,
    });
  }

  // Default error response — never leak stack traces in production
  res.status(err.status || 500).json({
    status: 0,
    message: nodeEnv === 'development' ? err.message : 'Internal server error',
    ...(nodeEnv === 'development' && { stack: err.stack })
  });
});

// Start server
const PORT = port || 5000;

const server = app.listen(PORT, async () => {
  try {
    require('./modules/collection/services/legalNoticeService').startWorker();
    console.log('✅ Legal notice batch worker started');
  } catch (legalNoticeWorkerError) {
    console.error('⚠️  Legal notice batch worker failed to start:', legalNoticeWorkerError.message);
  }

  // Schema drift guard — Digitap / eligibility / feature-vector columns
  try {
    const { assertSchemaOrWarn } = require('./utils/infra/schemaDriftGuard');
    await assertSchemaOrWarn();
  } catch (schemaErr) {
    console.error('❌ Schema drift guard failed:', schemaErr.message);
    if (process.env.SCHEMA_DRIFT_FAIL_HARD === 'true') {
      process.exit(1);
    }
  }

  // ✅ Initialize Socket.io
  socket.init(server);

  // Connect RabbitMQ (non-blocking — app falls back to sync if down)
  try {
    await rabbitmq.connect();

    // ✅ Start E-Sign worker IN-PROCESS so it has access to Socket.io
    // (Workers in startWorkers.js run in a separate process without Socket.io)
    try {
      const { startEsignWorker } = require('./workers/esignWorker');
      await startEsignWorker();
      console.log('✅ E-Sign Worker started in-process (with Socket.io access)');
      const { startBulkPunchWorker } = require('./workers/bulkPunchWorker');
      await startBulkPunchWorker();
      console.log('✅ Bulk punch worker started in-process');
      const { startDocumentZipWorker } = require('./workers/documentZipWorker');
      await startDocumentZipWorker();
      console.log('✅ Document ZIP Worker started in-process');
    } catch (workerErr) {
      console.error('⚠️  E-Sign Worker failed to start in-process:', workerErr.message);
    }

    try {
      if (process.env.AUTO_DEBIT_WORKER_ENABLED !== 'false') {
        const { startAutoDebitWorker } = require('./workers/autoDebitWorker');
        startAutoDebitWorker();
        console.log('✅ Auto-Debit Worker scheduled (eNACH T+2 presenter)');
      }
    } catch (autoDebitErr) {
      console.error('⚠️  Auto-Debit Worker failed to start:', autoDebitErr.message);
    }
  } catch (rmqErr) {
    console.error('⚠️  RabbitMQ connection failed during startup:', rmqErr.message);
    console.warn('⚠️  Running in fallback mode: all notifications/events will be processed synchronously');
  }

  try {
    if (process.env.PTP_LIFECYCLE_WORKER_ENABLED !== 'false') {
      const { startPtpLifecycleWorker } = require('./workers/ptpLifecycleWorker');
      startPtpLifecycleWorker();
      console.log('✅ PTP Lifecycle Worker scheduled (auto kept/broken after promise date)');
    }
  } catch (ptpErr) {
    console.error('⚠️  PTP Lifecycle Worker failed to start:', ptpErr.message);
  }

  // Ping Upstash Redis (non-blocking) to confirm REST connection
  try {
    const pingResponse = await redis.ping();
    if (pingResponse === 'PONG') {
      console.log('✅ Upstash Redis connected via REST');
    }
  } catch (redisErr) {
    console.error('⚠️  Upstash Redis connection failed during startup:', redisErr.message);
  }

  console.log(`
╔═══════════════════════════════════════════════════════════╗
║                                                           ║
║   🚀 Lendigo Microcare Fintech API Server                 ║
║                                                           ║
║   Environment: ${nodeEnv.padEnd(40)}║
║   Port: ${PORT.toString().padEnd(47)}║
║   API Version: v1${' '.repeat(39)}║
║   Mode: ${process.env.PM2_CLUSTER_ID ? 'PM2 Cluster (Instance: ' + process.env.pm_id + ')' : 'Standalone'}${' '.repeat(process.env.PM2_CLUSTER_ID ? 22 : 35)}║
║                                                           ║
║   Endpoints:                                              ║
║   - Auth:      /api/v1/auth                               ║
║   - Loan:      /api/v1/loan                               ║
║   - KYC:       /api/v1/kyc                                ║
║   - Documents: /api/v1/documents                          ║
║   - Admin:     /api/v1/admin                              ║
║   - Utility:   /api/v1/utility                            ║
║                                                           ║
╚═══════════════════════════════════════════════════════════╝
  `);

  // Tell PM2 that we are ready
  if (process.send) {
    process.send('ready');
  }
});

// Graceful shutdown handler
const gracefulShutdown = async (signal) => {
  console.log(`\n⚠️  Received ${signal}. Starting graceful shutdown...`);

  server.close(async () => {
    console.log('✅ HTTP server closed');

    // Flush any pending in-memory activity logs before closing DB connections
    try {
      const { flushLogs } = require('./utils/notification/activityLogger');
      await flushLogs();
      console.log('✅ Activity logs buffer flushed');
    } catch (logErr) {
      console.error('❌ Error flushing activity logs:', logErr?.message || logErr);
    }

    // Close databases independently - don't let one failure affect the other
    const closeResults = await Promise.allSettled([
      db.close(),
      rabbitmq.close()
    ]);

    const mysqlResult = closeResults[0];
    const rabbitmqResult = closeResults[1];

    if (mysqlResult.status === 'rejected') {
      console.error('❌ Error closing MySQL:', mysqlResult.reason?.message || mysqlResult.reason);
    } else {
      console.log('✅ MySQL connections closed');
    }

    if (rabbitmqResult.status === 'rejected') {
      console.error('❌ Error closing RabbitMQ:', rabbitmqResult.reason?.message || rabbitmqResult.reason);
    } else {
      console.log('✅ RabbitMQ connections closed');
    }

    const hasErrors = closeResults.some(r => r.status === 'rejected');
    process.exit(hasErrors ? 1 : 0);
  });

  // Force close after 10 seconds
  setTimeout(() => {
    console.error('❌ Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Top-level safety guards to prevent unhandled rejections from terminating Node 20
process.on('unhandledRejection', (reason, promise) => {
  console.error('[Process] Unhandled Rejection at:', promise, 'reason:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[Process] Uncaught Exception thrown:', err);
});

module.exports = app;

// 1775821359391