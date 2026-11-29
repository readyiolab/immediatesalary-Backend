require('dotenv').config();
/**
 * Master Workers Entry Point
 * Starts all background consumers for the Lendigo PM2 instance.
 */
const { startNotificationWorker } = require('./workers/notificationWorker');
const { startEsignWorker } = require('./workers/esignWorker');
const { startEventWorker } = require('./workers/eventWorker');
const { startCacheRefreshWorker } = require('./workers/cacheRefreshWorker');
const { startBankAnalysisWorker } = require('./workers/bankAnalysisWorker');
const { startAaReconcileWorker } = require('./workers/aaReconcileWorker');
const { startBulkPunchWorker } = require('./workers/bulkPunchWorker');
const { startDocumentZipWorker } = require('./workers/documentZipWorker');
const { startMandateReconcileWorker } = require('./workers/mandateReconcileWorker');

console.log('🚀 Starting background workers...');

// Run workers
startNotificationWorker().catch(err => console.error('Failed to start Notification Worker:', err));
startEsignWorker().catch(err => console.error('Failed to start Esign Worker:', err));
startEventWorker().catch(err => console.error('Failed to start Event Worker:', err));
startCacheRefreshWorker().catch(err => console.error('Failed to start Cache Refresh Worker:', err));
startBankAnalysisWorker().catch(err => console.error('Failed to start Bank Analysis Worker:', err));
if (process.env.AA_RECONCILE_WORKER_ENABLED !== 'false') {
    startAaReconcileWorker().catch(err => console.error('Failed to start AA Reconcile Worker:', err));
}
startBulkPunchWorker().catch(err => console.error('Failed to start Bulk Punch Worker:', err));
startDocumentZipWorker().catch(err => console.error('Failed to start Document ZIP Worker:', err));
startMandateReconcileWorker();

// Global error handlers
process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (err) => {
    console.error('Uncaught Exception thrown:', err);
});

