/**
 * CRIF Test Controller — standalone Digitap CRIF pull for admin testing.
 * Allows staff to look up a customer by mobile and fire a live CRIF pull,
 * storing the full response to tbl_cibil_reports.
 *
 * Routes (mounted at /api/v1/admin/bre):
 *   POST /crif-test/lookup   — resolve mobile → pre-fill form fields (no external API call)
 *   POST /crif-test/pull     — fire live Digitap CRIF pull, persist, return full response
 */
const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const digitapClient = require('../../../services/digitap/digitapClient');
const { mapDigitapCrifResponse } = require('../../credit-decision/integrations/digitapCrifMapper');
const {
  loadApplicantBundle,
  persistMappedReport,
  buildDigitapCrifBody,
} = require('../../../services/credit/digitapCreditAnalyticsService');

function normalizeMobile(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

/**
 * POST /crif-test/lookup
 * Body: { mobile }
 * Returns pre-filled form fields by looking up the customer in DB.
 * No external API call is made.
 */
exports.lookup = async (req, res) => {
  const raw = String(req.body?.mobile || '').trim();
  if (!raw) {
    return res.status(400).json({ status: 0, message: 'mobile is required' });
  }

  const mobile = normalizeMobile(raw);
  if (!/^[6-9]\d{9}$/.test(mobile)) {
    return res.status(400).json({ status: 0, message: 'Enter a valid 10-digit Indian mobile number' });
  }

  try {
    const user = await db.query(
      `SELECT id, mobile, email FROM ${TABLES.USERS} WHERE mobile = ? LIMIT 1`,
      [mobile]
    );
    if (!user) {
      return res.json({ status: 0, message: 'No customer found with this mobile number' });
    }

    const { payloadBase } = await loadApplicantBundle(user.id);

    return res.json({
      status: 1,
      data: {
        userId: user.id,
        mobile_no: payloadBase.mobile_no,
        name_lookup: payloadBase.prefill_lookup || '0',
        prefill_lookup: payloadBase.prefill_lookup || '0',
        first_name: payloadBase.first_name || '',
        last_name: payloadBase.last_name || '',
        pan: payloadBase.pan || '',
        date_of_birth: payloadBase.date_of_birth || '',
        gender: payloadBase.gender || '',
        email: payloadBase.email || '',
        address: payloadBase.address || '',
        city: payloadBase.city || '',
        state: payloadBase.state || '',
        pincode: payloadBase.pincode || '',
      },
    });
  } catch (err) {
    console.error('[CrifTest] lookup error:', err.message);
    return res.status(500).json({ status: 0, message: err.message || 'Lookup failed' });
  }
};

/**
 * POST /crif-test/pull
 * Body: { mobile_no, first_name, last_name, pan, address, city, state,
 *         pincode, date_of_birth, email, gender, prefill_lookup, userId? }
 * Fires a live Digitap CRIF pull, persists result, returns full response.
 */
exports.pull = async (req, res) => {
  const adminId = req.user?.id || req.admin?.id || 'unknown';
  const {
    mobile_no,
    first_name,
    last_name,
    pan,
    address,
    city,
    state,
    pincode,
    date_of_birth,
    email,
    gender,
    prefill_lookup,
    name_lookup,
    userId,
  } = req.body || {};

  // Validate required fields
  const missing = [];
  if (!mobile_no) missing.push('mobile_no');
  if (!pan) missing.push('pan');
  if (!date_of_birth) missing.push('date_of_birth');
  if (!address) missing.push('address');
  if (!city) missing.push('city');
  if (!state) missing.push('state');
  if (!pincode) missing.push('pincode');
  if (!email) missing.push('email');
  if (!gender) missing.push('gender');
  if (!first_name) missing.push('first_name');
  if (!last_name) missing.push('last_name');

  if (missing.length) {
    return res.status(400).json({ status: 0, message: `Missing required fields: ${missing.join(', ')}` });
  }

  const ts = Date.now();
  const clientRefNum = `CRIF-TEST-${adminId}-${ts}`.slice(0, 100);
  const prefill = String(prefill_lookup ?? name_lookup ?? '0') === '1' ? '1' : '0';

  const payloadBase = {
    mobile_no: normalizeMobile(mobile_no),
    prefill_lookup: prefill,
    pan: String(pan).toUpperCase().trim(),
    address,
    city,
    state,
    pincode: String(pincode).replace(/\D/g, ''),
    date_of_birth,
    email,
    gender,
    first_name,
    last_name,
  };

  const payload = buildDigitapCrifBody({
    payloadBase,
    clientRefNum,
  });

  // Audit — no PAN in log
  console.info(`[CrifTest] pull adminId=${adminId} mobile=${payload.mobile_no} ref=${clientRefNum}`);

  try {
    digitapClient.assertCreditLiveReady();
  } catch (gateErr) {
    return res.status(503).json({ status: 0, message: gateErr.message, code: gateErr.code });
  }

  try {
    const { httpStatus, data } = await digitapClient.postCrif('/credit_analytics/v2/cf', payload);

    const mappedBundle = mapDigitapCrifResponse(data, {
      httpStatus,
      clientRefNum,
      providerRequestId: data?.request_id || data?.requestId || null,
    });

    const { mapped, resultCode, hasResultJson } = mappedBundle;

    // Resolve userId from lookup or from DB by mobile
    let resolvedUserId = userId ? Number(userId) : null;
    if (!resolvedUserId) {
      const userRow = await db.query(
        `SELECT id FROM ${TABLES.USERS} WHERE mobile = ? LIMIT 1`,
        [normalizeMobile(mobile_no)]
      );
      resolvedUserId = userRow?.id || null;
    }

    let savedReport = null;
    if (hasResultJson || resultCode != null) {
      savedReport = await persistMappedReport({
        mapped: {
          ...mapped,
          client_ref_num: clientRefNum,
        },
        userId: resolvedUserId,
        applicationId: null,
        pdfMeta: null,
      });
    }

    // Extract rich display data from the raw vendor response
    const rawCreditReport =
      data?.result?.result_json?.credit_report ||
      data?.result?.result_json ||
      data?.result ||
      null;

    return res.json({
      status: 1,
      data: {
        resultCode,
        message: data?.message || '',
        clientRefNum,
        savedReportId: savedReport?.id || null,
        score: mapped?.cibil_score ?? null,
        scoreDate: mapped?.score_date ?? null,
        totalAccounts: mapped?.total_accounts ?? null,
        activeAccounts: mapped?.active_accounts ?? null,
        closedAccounts: mapped?.closed_accounts ?? null,
        overdueAccounts: mapped?.overdue_accounts_count ?? null,
        inquiries6m: mapped?.hard_inquiries_6months ?? null,
        inquiries12m: mapped?.hard_inquiries_12months ?? null,
        daysPastDue: mapped?.days_past_due ?? null,
        totalOverdue: mapped?.total_overdue_amount ?? null,
        tradelines: savedReport?.tradelines || [],
        rawCreditReport,
        rawVendorResponse: data,
      },
    });
  } catch (err) {
    console.error('[CrifTest] pull failed:', err.code || err.message);
    return res.status(500).json({
      status: 0,
      message: err.message || 'CRIF pull failed',
      code: err.code || null,
    });
  }
};
