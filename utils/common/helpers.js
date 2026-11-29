const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const moment = require('moment');

// Generate UUID
const generateUUID = () => uuidv4();

// Generate OTP — cryptographically secure (CRIT-04 fix)
const generateOTP = (length = 6) => {
  const max = Math.pow(10, length);
  const otp = crypto.randomInt(0, max);
  return otp.toString().padStart(length, '0');
};

// Generate Transaction ID
const generateTransactionId = () => {
  const prefix = 'TXN';
  const timestamp = Date.now().toString();
  const random = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `${prefix}${timestamp}${random}`;
};

/**
 * Normalize Indian mobile to 10 digits (handles +91, spaces, leading 0).
 */
const normalizeIndianMobile = (mobile) => {
  if (mobile === null || mobile === undefined) return '';
  const digits = String(mobile).replace(/\D/g, '');
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return digits;
};

const isValidIndianMobile = (mobile) => /^[6-9]\d{9}$/.test(normalizeIndianMobile(mobile));

// Mask mobile number
const maskMobile = (mobile) => {
  const normalized = normalizeIndianMobile(mobile);
  if (!normalized || normalized.length < 10) return mobile;
  return normalized.slice(0, 2) + '******' + normalized.slice(-2);
};

// Mask email
const maskEmail = (email) => {
  if (!email) return email;
  const [name, domain] = email.split('@');
  const maskedName = name.slice(0, 2) + '****' + name.slice(-1);
  return `${maskedName}@${domain}`;
};

// Mask account number
const maskAccountNumber = (accNo) => {
  if (!accNo || accNo.length < 4) return accNo;
  return '****' + accNo.slice(-4);
};

// Mask Aadhaar number
const maskAadhaar = (aadhaar) => {
  if (!aadhaar || aadhaar.length !== 12) return aadhaar;
  return 'XXXX-XXXX-' + aadhaar.slice(-4);
};

// Mask PAN
const maskPAN = (pan) => {
  if (!pan || pan.length !== 10) return pan;
  return pan.slice(0, 2) + '****' + pan.slice(-2);
};

// Calculate loan details
const calculateLoanDetails = (principal, tenureDays, interestRatePerDay, processingFeePercent) => {
  const { indiaTodayISO, addCalendarDays, calendarDaysBetween, ensureNotSunday } = require('../date/indiaCalendar');
  const start = indiaTodayISO();
  const dueDate = ensureNotSunday(addCalendarDays(start, tenureDays || 14));
  const effectiveTenure = calendarDaysBetween(start, dueDate) ?? (tenureDays || 14);
  const interestAmount = (principal * interestRatePerDay * effectiveTenure) / 100;
  const processingFee = (principal * processingFeePercent) / 100;
  const totalPayable = principal + interestAmount;
  const disbursalAmount = principal - processingFee;

  return {
    principal: principal ? parseFloat(principal.toFixed(3)) : 0,
    tenureDays: effectiveTenure,
    interestRatePerDay,
    interestAmount: interestAmount ? parseFloat(interestAmount.toFixed(3)) : 0,
    processingFeePercent,
    processingFee: processingFee ? parseFloat(processingFee.toFixed(3)) : 0,
    totalPayable: totalPayable ? parseFloat(totalPayable.toFixed(3)) : 0,
    disbursalAmount: disbursalAmount ? parseFloat(disbursalAmount.toFixed(3)) : 0,
    dueDate,
  };
};

// Calculate age from DOB
const calculateAge = (dob) => {
  return moment().diff(moment(dob), 'years');
};

// Validate PAN format
const isValidPAN = (pan) => {
  const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
  return panRegex.test(pan?.toUpperCase());
};

// Validate Aadhaar format
const isValidAadhaar = (aadhaar) => {
  const aadhaarRegex = /^[2-9]{1}[0-9]{11}$/;
  return aadhaarRegex.test(aadhaar);
};

// Validate IFSC code
const isValidIFSC = (ifsc) => {
  const ifscRegex = /^[A-Z]{4}0[A-Z0-9]{6}$/;
  return ifscRegex.test(ifsc?.toUpperCase());
};

// Validate mobile number
const isValidMobile = (mobile) => {
  const mobileRegex = /^[6-9]\d{9}$/;
  return mobileRegex.test(mobile);
};

// Validate email (requires a real domain with TLD; rejects malformed values)
const isValidEmail = (email) => {
  if (!email || typeof email !== 'string') return false;
  const value = email.trim();
  if (value.length > 254 || value.includes('..')) return false;
  const emailRegex =
    /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
  return emailRegex.test(value);
};

// Current time in India (IST, UTC+05:30) regardless of the server's timezone
const istNow = () => moment().utcOffset(330);

// Format date
const formatDate = (date, format = 'DD-MM-YYYY') => {
  return moment(date).format(format);
};

// Extract client IP address
const getClientIpAddress = (req) => {
  const forwarded = req.headers['x-forwarded-for'];
  let ipAddress;

  if (forwarded) {
    // x-forwarded-for can contain multiple IPs, get the first one
    ipAddress = forwarded.split(',')[0].trim();
  } else {
    ipAddress = req.connection?.remoteAddress ||
      req.socket?.remoteAddress ||
      req.connection?.socket?.remoteAddress ||
      'Unknown';
  }

  // Clean up IPv6 mapped IPv4 addresses (e.g., ::ffff:192.168.1.1)
  if (ipAddress.includes('::ffff:')) {
    ipAddress = ipAddress.replace(/^::ffff:/, '');
  }

  // Take only the first IP if multiple are present
  if (ipAddress.includes(',')) {
    ipAddress = ipAddress.split(',')[0].trim();
  }

  // Validate IP length (IPv6 max is 39 chars, IPv4 max is 15 chars)
  // We already expanded DB to 255, but 45 is a safe standard for a single IP.
  if (ipAddress.length > 45) {
    ipAddress = ipAddress.substring(0, 45);
  }

  return ipAddress;
};

// API Response helper
const apiResponse = (res, status, message, data = null, errors = null) => {
  const response = {
    status: status >= 200 && status < 300 ? 1 : 0,
    message
  };

  if (data !== null) response.data = data;
  if (errors !== null) response.errors = errors;

  return res.status(status).json(response);
};

// Success response
const successResponse = (res, message, data = null) => {
  return apiResponse(res, 200, message, data);
};

// Created response
const createdResponse = (res, message, data = null) => {
  return apiResponse(res, 201, message, data);
};

// Error response
const errorResponse = (res, message, status = 400, errors = null) => {
  return apiResponse(res, status, message, null, errors);
};

// Server error response
const serverError = (res, error) => {
  console.error('Server Error:', error);
  return apiResponse(res, 500, 'Internal server error', null,
    process.env.NODE_ENV === 'development' ? { error: error.message } : null
  );
};

/**
 * Handle database errors (like ER_DUP_ENTRY) and return user-friendly messages
 * @param {Object} res - Express response object
 * @param {Object} error - Error object from database
 */
const handleDatabaseError = (res, error) => {
  if (error.code === 'ER_DUP_ENTRY') {
    const message = error.sqlMessage || '';
    
    if (message.includes('uk_mobile') || message.includes('mobile')) {
      return errorResponse(res, 'An admin with this mobile number already exists.');
    }
    if (message.includes('uk_personal_email')) {
      return errorResponse(res, 'This email is already linked with another account. Use a different email or log in with that account.', 409);
    }
    if (message.includes('uk_email')) {
      return errorResponse(res, 'This email address is already registered.', 409);
    }
    
    return errorResponse(res, 'A record with these unique details already exists.');
  }
  
  return serverError(res, error);
};

/**
 * Normalize stored file URL for delivery (legacy Cloudinary URLs pass through unchanged).
 * @param {string} fileUrl - S3 or legacy Cloudinary URL
 * @returns {string}
 */
const transformStorageUrl = (fileUrl) => fileUrl;

/** @deprecated Use transformStorageUrl */
const transformCloudinaryUrl = transformStorageUrl;

/**
 * Get file extension from file URL or MIME type
 * @param {string} url - File URL
 * @param {string} mimeType - MIME type
 * @returns {string} File extension
 */
const getFileExtension = (url, mimeType = '') => {
  // Try to get from URL first
  if (url) {
    const urlLower = url.toLowerCase();
    if (urlLower.match(/\.pdf(\?|$)/)) return 'pdf';
    if (urlLower.match(/\.(jpg|jpeg)(\?|$)/)) return 'jpg';
    if (urlLower.match(/\.png(\?|$)/)) return 'png';
    if (urlLower.match(/\.webp(\?|$)/)) return 'webp';
  }

  // Fallback to MIME type
  if (mimeType.includes('pdf')) return 'pdf';
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg';
  if (mimeType.includes('png')) return 'png';
  if (mimeType.includes('webp')) return 'webp';

  return 'pdf'; // Default to PDF for documents
};

/**
 * Sanitize search query to prevent basic injection and clean up input
 */
const sanitizeSearchQuery = (query) => {
  if (!query) return '';
  // Trim and remove any control characters or potentially dangerous SQL characters
  // We allow alphanumeric, space, @, ., -, _
  return query
    .toString()
    .trim()
    .replace(/[^\w\s@\.\-_]/gi, '')
    .substring(0, 100); // Limit length
};

/**
 * Get current timestamp in DB format (YYYY-MM-DD HH:mm:ss)
 */
const getDbTimestamp = () => moment().format('YYYY-MM-DD HH:mm:ss');
const getDbDate = () => moment().format('YYYY-MM-DD');

/**
 * Log status change to history table (Centralized)
 */
const logStatusHistory = async (db, TABLES, applicationId, newStatus, changedBy = null, remarks = null) => {
  try {
    await db.insert(TABLES.STATUS_HISTORY, {
      application_id: applicationId,
      to_status: newStatus,
      changed_by: changedBy,
      changed_by_type: changedBy ? 'admin' : 'user',
      notes: remarks || null,
      created_at: getDbTimestamp()
    });
    return true;
  } catch (err) {
    console.error('Failed to log status change:', err);
    return false;
  }
};

/**
 * Parse JSON column values safely (handles legacy plain strings like "panNumber").
 */
const safeJsonParse = (value, fallback = null) => {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return value;
  const str = String(value).trim();
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    if (str.includes(',')) {
      return str.split(',').map((s) => s.trim()).filter(Boolean);
    }
    return str;
  }
};

module.exports = {
  safeJsonParse,
  getDbTimestamp,
  getDbDate,
  logStatusHistory,
  generateUUID,
  generateOTP,
  generateTransactionId,
  normalizeIndianMobile,
  isValidIndianMobile,
  maskMobile,
  maskEmail,
  maskAccountNumber,
  maskAadhaar,
  maskPAN,
  calculateLoanDetails,
  calculateAge,
  isValidPAN,
  isValidAadhaar,
  isValidIFSC,
  isValidMobile,
  isValidEmail,
  formatDate,
  istNow,
  getClientIpAddress,
  apiResponse,
  successResponse,
  createdResponse,
  errorResponse,
  serverError,
  handleDatabaseError,
  transformStorageUrl,
  transformCloudinaryUrl,
  getFileExtension,
  sanitizeSearchQuery
};
