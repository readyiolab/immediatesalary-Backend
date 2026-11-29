const axios = require('axios');
const https = require('https');
const NodeCache = require('node-cache');
const Bottleneck = require('bottleneck');
const { withRetry, CircuitBreaker, createRetriableAxios } = require('../../utils/infra/retry');
const {
  digilockerClientId,
  digilockerClientSecret,
  digilockerRedirectUri,
  digilockerBaseUrl,
  pincodeApiUrl
} = require('../../config/dotenvConfig');

// ==========================================
// CACHING & RATE LIMITING SETUP
// ==========================================

// Cache for pincode and IFSC data (30 days TTL)
const apiCache = new NodeCache({
  stdTTL: 2592000,  // 30 days 
  checkperiod: 86400,  // Check for expired keys every 24 hours
  maxKeys: 50000  // Increased capacity
});

// Request queue to prevent overwhelming external APIs
const apiLimiter = new Bottleneck({
  maxConcurrent: 20,     // Max 20 concurrent requests to external APIs
  minTime: 50,           // Min 50ms between requests
  reservoir: 300,        // Max 300 requests per minute
  reservoirRefreshAmount: 300,
  reservoirRefreshInterval: 60 * 1000  // Refresh every minute
});

// ==========================================
// CIRCUIT BREAKERS FOR CRITICAL SERVICES
// ==========================================

const circuitBreakers = {
  pincode: new CircuitBreaker({ name: 'PincodeAPI', failureThreshold: 5, resetTimeout: 60000 }),
  ifsc: new CircuitBreaker({ name: 'IFSCAPI', failureThreshold: 5, resetTimeout: 60000 }),
  digilocker: new CircuitBreaker({ name: 'DigiLocker', failureThreshold: 3, resetTimeout: 120000 }),
  accountAggregator: new CircuitBreaker({ name: 'AccountAggregator', failureThreshold: 3, resetTimeout: 120000 })
};

// Create retriable axios instance for external APIs
const retriableAxios = createRetriableAxios({
  timeout: 30000,
  maxAttempts: 3,
  baseDelay: 1000,
  context: 'ExternalAPI'
});

// ==========================================
// PINCODE API SERVICE
// ==========================================

const INDIA_POST_PINCODE_BASE =
  pincodeApiUrl || 'https://api.postalpincode.in/pincode';

// api.postalpincode.in currently serves an expired TLS cert; scoped agent for that host only.
// HIGH-08 fix: Log prominent warning in production — this weakens security for this one endpoint.
const indiaPostHttpsAgent = new https.Agent({ rejectUnauthorized: false });
if (process.env.NODE_ENV === 'production') {
  console.warn('⚠️  [SECURITY] TLS certificate verification DISABLED for India Post Pincode API (api.postalpincode.in). This is a known issue with their expired cert. Replace with a secure pincode provider when available.');
}

const PINCODE_HTTP_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; Immediate Salary/1.0)',
  Accept: 'application/json',
};

const parseIndiaPostPincodePayload = (payload, pincode) => {
  const record = Array.isArray(payload) ? payload[0] : payload;
  if (!record || record.Status !== 'Success' || !Array.isArray(record.PostOffice) || record.PostOffice.length === 0) {
    return null;
  }

  const postOffice = record.PostOffice[0];
  return {
    pincode,
    city: postOffice.District,
    state: postOffice.State,
    country: postOffice.Country || 'India',
    district: postOffice.District,
    region: postOffice.Region,
    source: 'india_post',
  };
};

const fetchFromIndiaPost = async (pincode) => {
  const url = `${INDIA_POST_PINCODE_BASE}/${pincode}`;
  const response = await axios.get(url, {
    timeout: 6000,
    httpsAgent: indiaPostHttpsAgent,
    headers: PINCODE_HTTP_HEADERS,
  });

  const parsed = parseIndiaPostPincodePayload(response.data, pincode);
  if (!parsed) {
    throw new Error('India Post API returned no results');
  }
  return parsed;
};

const isPincodeTimeoutError = (error) =>
  error?.code === 'ECONNABORTED' || (error?.message || '').toLowerCase().includes('timeout');

// Core pincode fetch function (wrapped by limiter)
const _fetchPincodeDetails = async (pincode) => {
  console.log(`[PincodeAPI] Fetching details for ${pincode} (India Post: ${INDIA_POST_PINCODE_BASE}/${pincode})`);

  try {
    return await fetchFromIndiaPost(pincode);
  } catch (indiaPostError) {
    console.warn(`[PincodeAPI] India Post lookup failed for ${pincode}: ${indiaPostError.message}`);

    if (isPincodeTimeoutError(indiaPostError)) {
      throw new Error('Pincode lookup timed out. Please enter city and state manually.');
    }

    throw new Error('Pincode details not found. Please enter city and state manually.');
  }
};

// Rate-limited fetch function
const limitedPincodeFetch = apiLimiter.wrap(_fetchPincodeDetails);

const getPincodeDetails = async (pincode) => {
  // Validate pincode format (6 digits)
  if (!/^\d{6}$/.test(pincode)) {
    return { success: false, message: 'Invalid pincode format. Must be 6 digits.' };
  }

  // Check cache first
  const cacheKey = `pincode_${pincode}`;
  const cached = apiCache.get(cacheKey);
  if (cached) {
    console.log(`Cache HIT for pincode: ${pincode}`);
    return { success: true, data: cached, cached: true };
  }

  try {
    return await circuitBreakers.pincode.execute(async () => {
      return withRetry(async () => {
        // Fetch via rate-limited queue
        console.log(`Cache MISS for pincode: ${pincode}, fetching...`);
        const data = await limitedPincodeFetch(pincode);

        // Cache the result
        apiCache.set(cacheKey, data);

        return { success: true, data: data };
      }, { maxAttempts: 1, context: 'PincodeAPI' });
    }, () => ({ success: false, isCircuitOpen: true, message: 'Pincode service temporarily unavailable (Circuit Open)' }));
  } catch (error) {
    console.error(`[ExternalAPI:Pincode] Error fetching details for ${pincode}:`, error.message);
    return { 
      success: false, 
      message: error.message || 'Failed to fetch pincode details',
      isError: true 
    };
  }
};


// ==========================================
// DIGILOCKER API SERVICE
// ==========================================
class DigiLockerService {
  constructor() {
    this.baseUrl = digilockerBaseUrl || 'https://api.digitallocker.gov.in';
    this.clientId = digilockerClientId;
    this.clientSecret = digilockerClientSecret;
    this.redirectUri = digilockerRedirectUri;
  }

  // Generate authorization URL
  getAuthorizationUrl(state) {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      state: state,
      scope: 'openid'
    });

    return `${this.baseUrl}/public/oauth2/1/authorize?${params.toString()}`;
  }

  // Exchange code for token
  async getAccessToken(code) {
    return circuitBreakers.digilocker.execute(async () => {
      return withRetry(async () => {
        const response = await retriableAxios.post(`${this.baseUrl}/public/oauth2/1/token`, {
          code: code,
          grant_type: 'authorization_code',
          client_id: this.clientId,
          client_secret: this.clientSecret,
          redirect_uri: this.redirectUri
        });
        return { success: true, data: response.data };
      }, { maxAttempts: 3, context: 'DigiLocker:Token' });
    }, () => ({ success: false, isCircuitOpen: true, message: 'DigiLocker service temporarily unavailable (Circuit Open)' }));
  }

  // Fetch Aadhaar details
  async getAadhaarDetails(accessToken) {
    return circuitBreakers.digilocker.execute(async () => {
      return withRetry(async () => {
        const response = await retriableAxios.get(`${this.baseUrl}/public/oauth2/1/xml/eaadhaar`, {
          headers: { 'Authorization': `Bearer ${accessToken}` }
        });
        return { success: true, data: response.data };
      }, { maxAttempts: 3, context: 'DigiLocker:Aadhaar' });
    }, () => ({ success: false, isCircuitOpen: true, message: 'DigiLocker service temporarily unavailable (Circuit Open)' }));
  }

  // Fetch PAN details
  async getPANDetails(accessToken) {
    return circuitBreakers.digilocker.execute(async () => {
      return withRetry(async () => {
        const response = await retriableAxios.get(`${this.baseUrl}/public/oauth2/2/xml/PANCR`, {
          headers: { 'Authorization': `Bearer ${accessToken}` }
        });
        return { success: true, data: response.data };
      }, { maxAttempts: 3, context: 'DigiLocker:PAN' });
    }, () => ({ success: false, message: 'DigiLocker service temporarily unavailable' }));
  }

  // Verify user documents
  async verifyDocument(accessToken, docType) {
    return circuitBreakers.digilocker.execute(async () => {
      return withRetry(async () => {
        const response = await retriableAxios.get(`${this.baseUrl}/public/oauth2/1/file/${docType}`, {
          headers: { 'Authorization': `Bearer ${accessToken}` }
        });
        return { success: true, data: response.data };
      }, { maxAttempts: 3, context: 'DigiLocker:Document' });
    }, () => ({ success: false, message: 'DigiLocker service temporarily unavailable' }));
  }
}

// ==========================================
// ACCOUNT AGGREGATOR SERVICE (Digitap Bank Data hard replacement)
// ==========================================
const digitapBankDataService = require('../account-aggregator/digitapBankDataService');
const config = require('../../config/dotenvConfig');

class AccountAggregatorService {
  /**
   * Create hosted Bank Data consent URL (Digitap generateurl).
   * Returns { success, data: { consentId/requestId, hostedUrl, clientRefNum } }
   */
  async createConsentRequest(userId, mobile, purpose = 'Loan Application', opts = {}) {
    try {
      const clientRefNum =
        opts.clientRefNum || `AA-${userId}-${Date.now()}`.slice(0, 50);
      const result = await digitapBankDataService.generateUrl({
        clientRefNum,
        mobile,
        callbackUrl: opts.callbackUrl || config.digitapCallbackUrl,
        returnUrl: opts.returnUrl || config.digitapReturnUrl,
        aaVendor: opts.aaVendor || config.digitapAaVendor,
      });
      return {
        success: true,
        data: {
          consentId: result.requestId,
          ConsentHandle: result.requestId,
          requestId: result.requestId,
          hostedUrl: result.hostedUrl,
          clientRefNum: result.clientRefNum,
          purpose,
        },
      };
    } catch (err) {
      return {
        success: false,
        message: err.vendorMessage || err.message || 'Digitap Bank Data generateurl failed',
        code: err.code,
        httpStatus: err.httpStatus,
        txnId: err.txnId || null,
        requestId: err.requestId || null,
        clientRefNum: err.clientRefNum || null,
      };
    }
  }

  async getConsentStatus(consentId) {
    try {
      const result = await digitapBankDataService.statusCheck(consentId);
      const mapped = digitapBankDataService.mapTxnStatusToConsent(result.txnStatus);
      return {
        success: result.success,
        data: {
          status: mapped.localStatus,
          reason: mapped.reason,
          providerStatus: mapped.providerStatus,
          providerCode: mapped.providerCode,
          txnId: mapped.txnId,
          terminal: mapped.terminal,
          txn_status: result.txnStatus,
          raw: result.raw,
        },
      };
    } catch (err) {
      return {
        success: false,
        message: err.message || 'Digitap Bank Data statuscheck failed',
        code: err.code,
      };
    }
  }

  async fetchFIData(_sessionId, consentOrTxnId, opts = {}) {
    try {
      const txnId = opts.txnId || consentOrTxnId;
      const result = await digitapBankDataService.retrieveReport(txnId, {
        reportType: 'json',
        reportSubtype: opts.reportSubtype || config.digitapBankReportSubtype,
      });
      return { success: true, data: result.report, raw: result.raw };
    } catch (err) {
      return {
        success: false,
        message: err.message || 'Digitap Bank Data retrievereport failed',
        code: err.code,
      };
    }
  }
}

// ==========================================
// IFSC CODE VALIDATION SERVICE
// ==========================================

// Core IFSC fetch function (wrapped by limiter)
const _fetchIFSCDetails = async (ifsc) => {
  try {
    const response = await axios.get(`https://ifsc.razorpay.com/${ifsc}`, {
      timeout: 10000
    });

    // Validate response data has expected fields before destructuring
    if (response.data && response.data.BANK && response.data.BRANCH) {
      return {
        bank: response.data.BANK,
        branch: response.data.BRANCH,
        address: response.data.ADDRESS || null,
        city: response.data.CITY || null,
        state: response.data.STATE || null,
        contact: response.data.CONTACT || null
      };
    }

    throw new Error('Invalid IFSC code');
  } catch (error) {
    // Handle 404 - IFSC code doesn't exist
    if (error.response && error.response.status === 404) {
      const err = new Error('Invalid IFSC code. Please verify and try again.');
      err.statusCode = 400;
      err.isUserError = true;
      throw err;
    }
    // Handle timeout
    if (error.code === 'ECONNABORTED') {
      throw new Error('IFSC validation service timeout. Please try again.');
    }
    // Re-throw other errors
    throw error;
  }
};

// Rate-limited fetch function
const limitedIFSCFetch = apiLimiter.wrap(_fetchIFSCDetails);

const validateIFSC = async (ifsc) => {
  const upperIfsc = ifsc.toUpperCase();

  // Check cache first
  const cacheKey = `ifsc_${upperIfsc}`;
  const cached = apiCache.get(cacheKey);
  if (cached) {
    console.log(`Cache HIT for IFSC: ${upperIfsc}`);
    return { success: true, data: cached, cached: true };
  }

  return circuitBreakers.ifsc.execute(async () => {
    return withRetry(async () => {
      // Fetch via rate-limited queue
      console.log(`Cache MISS for IFSC: ${upperIfsc}, fetching...`);
      const data = await limitedIFSCFetch(upperIfsc);

      // Cache the result
      apiCache.set(cacheKey, data);

      return { success: true, data: data };
    }, { maxAttempts: 3, context: 'IFSCAPI' });
  }, () => ({ success: false, isCircuitOpen: true, message: 'IFSC service temporarily unavailable (Circuit Open)' }));
};


// Export all services
const digiLockerService = new DigiLockerService();
const accountAggregatorService = new AccountAggregatorService();

module.exports = {
  getPincodeDetails,
  validateIFSC,
  digiLockerService,
  accountAggregatorService
};
