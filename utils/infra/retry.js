/**
 * Fintech-Grade Retry Utility
 * 
 * Provides robust retry logic with:
 * - Exponential backoff with jitter
 * - Circuit breaker pattern
 * - Configurable retry conditions
 * - Comprehensive logging
 */

// ==========================================
// RETRY CONFIGURATION
// ==========================================

const parseEnvNumber = (key, fallback) => {
    const raw = process.env[key];
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
};

const DEFAULT_OPTIONS = {
    maxAttempts: parseEnvNumber('RETRY_MAX_ATTEMPTS', 3),
    baseDelay: parseEnvNumber('RETRY_BASE_DELAY_MS', 1000),
    maxDelay: parseEnvNumber('RETRY_MAX_DELAY_MS', 30000),
    factor: parseEnvNumber('RETRY_FACTOR', 2),
    jitter: parseEnvNumber('RETRY_JITTER', 0.3),
    retryIf: null,
    onRetry: null,
    context: 'operation'
};

// ==========================================
// RETRYABLE ERROR DETECTION
// ==========================================

/**
 * Default list of retryable error codes/conditions
 */
const RETRYABLE_ERROR_CODES = new Set([
    // Network errors
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EAI_AGAIN',
    'EPIPE',
    'EHOSTUNREACH',
    'ENETUNREACH',

    // MySQL transient errors
    'PROTOCOL_CONNECTION_LOST',
    'PROTOCOL_SEQUENCE_TIMEOUT',
    'ER_LOCK_DEADLOCK',
    'ER_LOCK_WAIT_TIMEOUT',
    'ER_CON_COUNT_ERROR',
    'ECONNRESET',

    // HTTP status codes that are retryable
    408, // Request Timeout
    429, // Too Many Requests
    500, // Internal Server Error
    502, // Bad Gateway
    503, // Service Unavailable
    504  // Gateway Timeout
]);

/**
 * Check if an error is retryable
 */
const isRetryableError = (error) => {
    // Check error code
    if (error.code && RETRYABLE_ERROR_CODES.has(error.code)) {
        return true;
    }

    // Check HTTP status
    if (error.response?.status && RETRYABLE_ERROR_CODES.has(error.response.status)) {
        return true;
    }

    // Check for specific error messages
    const message = (error.message || '').toLowerCase();
    if (
        message.includes('timeout') ||
        message.includes('econnreset') ||
        message.includes('socket hang up') ||
        message.includes('network') ||
        message.includes('connection') ||
        message.includes('deadlock') ||
        message.includes('too many connections')
    ) {
        return true;
    }

    return false;
};

// ==========================================
// EXPONENTIAL BACKOFF WITH JITTER
// ==========================================

/**
 * Calculate delay for a given attempt using exponential backoff with jitter
 */
const calculateDelay = (attempt, options) => {
    const { baseDelay, maxDelay, factor, jitter } = options;

    // Exponential backoff: baseDelay * factor^attempt
    let delay = baseDelay * Math.pow(factor, attempt - 1);

    // Apply jitter to prevent thundering herd
    const jitterAmount = delay * jitter;
    delay = delay + (Math.random() * jitterAmount * 2 - jitterAmount);

    // Cap at maxDelay
    return Math.min(delay, maxDelay);
};

/**
 * Sleep for specified milliseconds
 */
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// ==========================================
// CORE RETRY FUNCTION
// ==========================================

/**
 * Execute a function with retry logic
 * 
 * @param {Function} fn - Async function to execute
 * @param {Object} options - Retry configuration
 * @returns {Promise} - Result of the function
 * 
 * @example
 * const result = await withRetry(
 *   () => axios.get('https://api.example.com/data'),
 *   { maxAttempts: 3, context: 'FetchUserData' }
 * );
 */
const withRetry = async (fn, options = {}) => {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const { maxAttempts, retryIf, onRetry, context } = opts;

    let lastError;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            return await fn();
        } catch (error) {
            lastError = error;

            // Check if we should retry
            const shouldRetry = retryIf
                ? retryIf(error, attempt)
                : isRetryableError(error);

            // If not retryable or last attempt, throw
            if (!shouldRetry || attempt === maxAttempts) {
                console.error(`[Retry:${context}] Failed after ${attempt} attempt(s):`, error.message);
                throw error;
            }

            // Calculate delay
            const delay = calculateDelay(attempt, opts);

            // Log retry attempt
            console.warn(
                `[Retry:${context}] Attempt ${attempt}/${maxAttempts} failed: ${error.message}. ` +
                `Retrying in ${Math.round(delay)}ms...`
            );

            // Call onRetry callback if provided
            if (onRetry) {
                try {
                    await onRetry(error, attempt, delay);
                } catch (callbackError) {
                    console.error(`[Retry:${context}] onRetry callback error:`, callbackError.message);
                }
            }

            // Wait before retrying
            await sleep(delay);
        }
    }

    throw lastError;
};

// ==========================================
// CIRCUIT BREAKER
// ==========================================

/**
 * Circuit Breaker implementation
 * Prevents repeated calls to a failing service
 */
class CircuitBreaker {
    constructor(options = {}) {
        this.failureThreshold = options.failureThreshold || 5;
        this.resetTimeout = options.resetTimeout || 60000; // 1 minute
        this.halfOpenMaxAttempts = options.halfOpenMaxAttempts || 1;
        this.name = options.name || 'default';

        this.state = 'CLOSED';
        this.failureCount = 0;
        this.successCount = 0;
        this.lastFailureTime = null;
        this.halfOpenAttempts = 0;
    }

    /**
     * Check if circuit allows request
     */
    canRequest() {
        if (this.state === 'CLOSED') {
            return true;
        }

        if (this.state === 'OPEN') {
            // Check if enough time has passed to try again
            const now = Date.now();
            if (now - this.lastFailureTime >= this.resetTimeout) {
                this.state = 'HALF_OPEN';
                this.halfOpenAttempts = 0;
                console.log(`[CircuitBreaker:${this.name}] Transitioning to HALF_OPEN`);
                return true;
            }
            return false;
        }

        if (this.state === 'HALF_OPEN') {
            return this.halfOpenAttempts < this.halfOpenMaxAttempts;
        }

        return false;
    }

    /**
     * Record a successful call
     */
    recordSuccess() {
        if (this.state === 'HALF_OPEN') {
            this.successCount++;
            if (this.successCount >= 1) {
                this.state = 'CLOSED';
                this.failureCount = 0;
                this.successCount = 0;
                console.log(`[CircuitBreaker:${this.name}] Circuit CLOSED after successful recovery`);
            }
        } else {
            this.failureCount = 0;
        }
    }

    /**
     * Record a failed call
     */
    recordFailure() {
        this.failureCount++;
        this.lastFailureTime = Date.now();

        if (this.state === 'HALF_OPEN') {
            this.halfOpenAttempts++;
            if (this.halfOpenAttempts >= this.halfOpenMaxAttempts) {
                this.state = 'OPEN';
                console.warn(`[CircuitBreaker:${this.name}] Circuit OPEN after half-open failure`);
            }
        } else if (this.failureCount >= this.failureThreshold) {
            this.state = 'OPEN';
            console.warn(`[CircuitBreaker:${this.name}] Circuit OPEN after ${this.failureCount} failures`);
        }
    }

    /**
     * Execute function with circuit breaker protection
     */
    async execute(fn, fallback = null) {
        if (!this.canRequest()) {
            console.warn(`[CircuitBreaker:${this.name}] Circuit is OPEN, rejecting request`);
            if (fallback) {
                return fallback();
            }
            throw new Error(`Circuit breaker is open for: ${this.name}`);
        }

        try {
            const result = await fn();
            this.recordSuccess();
            return result;
        } catch (error) {
            this.recordFailure();
            throw error;
        }
    }

    /**
     * Get current circuit state
     */
    getState() {
        return {
            name: this.name,
            state: this.state,
            failureCount: this.failureCount,
            lastFailureTime: this.lastFailureTime
        };
    }

    /**
     * Force reset the circuit
     */
    reset() {
        this.state = 'CLOSED';
        this.failureCount = 0;
        this.successCount = 0;
        this.lastFailureTime = null;
        console.log(`[CircuitBreaker:${this.name}] Circuit manually reset to CLOSED`);
    }
}

// ==========================================
// AXIOS RETRY INTERCEPTOR
// ==========================================

const axios = require('axios');

/**
 * Create an Axios instance with built-in retry logic
 */
const createRetriableAxios = (options = {}) => {
    const instance = axios.create({
        timeout: options.timeout || 30000,
        ...options.axiosConfig
    });

    const retryOptions = {
        maxAttempts: options.maxAttempts || 3,
        baseDelay: options.baseDelay || 1000,
        maxDelay: options.maxDelay || 10000,
        factor: options.factor || 2,
        jitter: options.jitter || 0.3,
        context: options.context || 'HTTP',
        retryIf: typeof options.retryIf === 'function' ? options.retryIf : isRetryableError,
    };

    // Add response interceptor for retry logic
    instance.interceptors.response.use(
        (response) => response,
        async (error) => {
            const config = error.config;
            if (!config) {
                return Promise.reject(error);
            }

            // Initialize retry count
            config.__retryCount = config.__retryCount || 0;

            // Check if we should retry (transient only — never business declines)
            if (config.__retryCount >= retryOptions.maxAttempts || !retryOptions.retryIf(error)) {
                return Promise.reject(error);
            }

            config.__retryCount++;

            // Calculate delay
            const delay = calculateDelay(config.__retryCount, retryOptions);

            console.warn(
                `[HTTP Retry] ${config.method?.toUpperCase()} ${config.url} failed: ${error.message}. ` +
                `Attempt ${config.__retryCount}/${retryOptions.maxAttempts}. Retrying in ${Math.round(delay)}ms...`
            );

            // Wait and retry
            await sleep(delay);
            return instance(config);
        }
    );

    return instance;
};

// ==========================================
// DATABASE-SPECIFIC RETRY
// ==========================================

/**
 * Retry wrapper specifically for database operations
 */
const withDatabaseRetry = async (fn, context = 'DB') => {
    return withRetry(fn, {
        maxAttempts: 3,
        baseDelay: 500,
        maxDelay: 5000,
        context: context,
        retryIf: (error) => {
            // Only retry transient database errors
            const retryableCodes = [
                'PROTOCOL_CONNECTION_LOST',
                'PROTOCOL_SEQUENCE_TIMEOUT',
                'ER_LOCK_DEADLOCK',
                'ER_LOCK_WAIT_TIMEOUT',
                'ER_CON_COUNT_ERROR',
                'ECONNRESET',
                'ETIMEDOUT'
            ];
            return retryableCodes.includes(error.code) ||
                (error.message || '').toLowerCase().includes('deadlock');
        }
    });
};

// ==========================================
// NOTIFICATION-SPECIFIC RETRY
// ==========================================

/**
 * Retryable SMTP / mail-provider transient failures
 */
const isRetryableSmtpError = (error) => {
    const responseCode = Number(error.responseCode || error.status || 0);
    if ([421, 450, 451, 452, 454].includes(responseCode)) return true;

    const message = (error.message || '').toLowerCase();
    if (
        message.includes('greeting') ||
        message.includes('unexpected socket') ||
        message.includes('smtp') ||
        message.includes('mail') ||
        message.includes('tls') ||
        message.includes('certificate')
    ) {
        return true;
    }
    return false;
};

/**
 * Retry wrapper for notification services (SMS, Email)
 */
const withNotificationRetry = async (fn, context = 'Notification') => {
    return withRetry(fn, {
        maxAttempts: 3,
        baseDelay: 2000,
        maxDelay: 15000,
        context: context,
        retryIf: (error) => {
            const status = error.response?.status;

            // Don't retry on 4xx errors (except 429)
            if (status && status >= 400 && status < 500 && status !== 429) {
                return false;
            }

            return isRetryableError(error) || isRetryableSmtpError(error);
        }
    });
};

/**
 * Faster retries for login/register OTP delivery (user is waiting on screen)
 */
const withOtpDeliveryRetry = async (fn, context = 'OTP') => {
    return withRetry(fn, {
        maxAttempts: 3,
        baseDelay: 600,
        maxDelay: 2500,
        context: context,
        retryIf: (error) => {
            const status = error.response?.status;
            if (status && status >= 400 && status < 500 && status !== 429) {
                return false;
            }
            return isRetryableError(error) || isRetryableSmtpError(error);
        }
    });
};

// ==========================================
// IDEMPOTENCY HELPER
// ==========================================

/**
 * Generate idempotency key for financial transactions
 * Format: {prefix}_{timestamp}_{random}
 */
const generateIdempotencyKey = (prefix = 'TXN') => {
    const timestamp = Date.now();
    const random = Math.random().toString(36).substring(2, 10);
    return `${prefix}_${timestamp}_${random}`;
};

// ==========================================
// EXPORTS
// ==========================================

module.exports = {
    // Core functions
    withRetry,
    isRetryableError,
    calculateDelay,
    sleep,

    // Specialized retry wrappers
    withDatabaseRetry,
    withNotificationRetry,
    withOtpDeliveryRetry,
    isRetryableSmtpError,

    // Circuit breaker
    CircuitBreaker,

    // HTTP client
    createRetriableAxios,

    // Helpers
    generateIdempotencyKey,

    // Constants
    RETRYABLE_ERROR_CODES,
    DEFAULT_OPTIONS
};
