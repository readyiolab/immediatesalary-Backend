const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { normalizeParticulars, emptyParticulars } = require('./camFieldCatalog');

function parseJsonMaybe(value) {
  if (value == null) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function normalizeCamPayload(payload = {}) {
  const particulars = normalizeParticulars(
    payload.particulars || payload.particulars_json || {}
  );
  return {
    recommendation: payload.recommendation || null,
    policy_notes: payload.policy_notes || null,
    income_assessment: payload.income_assessment || null,
    obligation_assessment: payload.obligation_assessment || null,
    risk_assessment: payload.risk_assessment || null,
    maker_remarks: payload.maker_remarks || payload.particulars?.remark || null,
    checker_remarks: payload.checker_remarks || null,
    decision_summary: payload.decision_summary || null,
    particulars,
  };
}

/** Read-only SELECT — does not create a row. */
async function getCamRow(applicationId) {
  try {
    return await db.query(
      `SELECT id, application_id, recommendation, policy_notes, income_assessment,
              obligation_assessment, risk_assessment, maker_remarks, checker_remarks,
              decision_summary, particulars_json, latest_version_no,
              last_saved_by_admin_id, last_submitted_version_id, created_at, updated_at
       FROM ${TABLES.APPLICATION_CAM}
       WHERE application_id = ?`,
      [applicationId]
    );
  } catch (err) {
    if (String(err.message || '').includes('particulars_json')) {
      return db.query(
        `SELECT * FROM ${TABLES.APPLICATION_CAM} WHERE application_id = ?`,
        [applicationId]
      );
    }
    throw err;
  }
}

async function getOrCreateCam(applicationId, preloaded) {
  if (preloaded) return preloaded;
  if (preloaded !== null) {
    const row = await getCamRow(applicationId);
    if (row) return row;
  }
  const created = await db.insert(TABLES.APPLICATION_CAM, {
    application_id: applicationId,
    latest_version_no: 0,
  });
  return {
    id: created.insertId,
    application_id: applicationId,
    latest_version_no: 0,
  };
}

function shapeCamRow(row) {
  if (!row) return null;
  const fromCol = parseJsonMaybe(row.particulars_json) || {};
  const calcAudit = fromCol.__calc_audit || fromCol.calc_audit || null;
  const particulars = normalizeParticulars(fromCol);
  const { particulars_json: _omit, ...rest } = row;
  return {
    ...rest,
    particulars,
    calc_audit: calcAudit,
  };
}

function emptyCamResponse(applicationId) {
  return {
    application_id: applicationId,
    recommendation: null,
    policy_notes: null,
    income_assessment: null,
    obligation_assessment: null,
    risk_assessment: null,
    maker_remarks: null,
    checker_remarks: null,
    decision_summary: null,
    latest_version_no: 0,
    particulars: emptyParticulars(),
    calc_audit: null,
    versions: [],
  };
}

async function saveCam(applicationId, payload, adminId, existingCam) {
  const cam = await getOrCreateCam(applicationId, existingCam);
  const nextVersionNo = Number(cam.latest_version_no || 0) + 1;
  const normalized = normalizeCamPayload(payload);
  const { particulars, ...legacy } = normalized;
  const calcAudit = payload.calc_audit || null;

  // Persist client-calculated particulars + audit (no server-side recalculate)
  if (particulars.decision) {
    legacy.recommendation = legacy.recommendation || particulars.decision;
    legacy.decision_summary =
      legacy.decision_summary || particulars.decision_reason || null;
    legacy.risk_assessment = legacy.risk_assessment || particulars.risk_profile || null;
  }

  const persistBlob = { ...particulars, __calc_audit: calcAudit };

  const updatePayload = {
    ...legacy,
    latest_version_no: nextVersionNo,
    last_saved_by_admin_id: adminId,
  };
  try {
    updatePayload.particulars_json = JSON.stringify(persistBlob);
  } catch {
    /* column may not exist yet — snapshot still has particulars */
  }

  try {
    await db.update(TABLES.APPLICATION_CAM, updatePayload, 'id = ?', [cam.id]);
  } catch (err) {
    if (String(err.message || '').includes('particulars_json')) {
      delete updatePayload.particulars_json;
      await db.update(TABLES.APPLICATION_CAM, updatePayload, 'id = ?', [cam.id]);
    } else {
      throw err;
    }
  }

  const snapshot = {
    application_id: applicationId,
    version_no: nextVersionNo,
    ...legacy,
    particulars,
    calc_audit: calcAudit,
  };
  const version = await db.insert(TABLES.APPLICATION_CAM_VERSIONS, {
    application_id: applicationId,
    cam_id: cam.id,
    version_no: nextVersionNo,
    snapshot_json: JSON.stringify(snapshot),
    saved_by_admin_id: adminId,
  });

  const savedRow = {
    ...cam,
    ...updatePayload,
    id: cam.id,
    application_id: applicationId,
  };

  return {
    cam: { ...shapeCamRow(savedRow), calc_audit: calcAudit },
    versionId: version.insertId,
    versionNo: nextVersionNo,
    calc_audit: calcAudit,
  };
}

function formatIsoDateOnly(d) {
  if (!d) return null;
  if (d instanceof Date) {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  const s = String(d).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/**
 * Synchronize CAM particulars with the final offer parameters or actual punched disbursal.
 * Keeps CAM aligned with loan agreement, disbursal sheet, and repayment schedule.
 */
async function syncCamFromLoanTerms(applicationId, terms = {}, adminId = null) {
  const cam = await getCamRow(applicationId);
  if (!cam) return null;

  let currentParticulars = parseJsonMaybe(cam.particulars_json) || {};
  let changed = false;

  if (terms.approvedAmount != null && Number(terms.approvedAmount) > 0) {
    const amtStr = String(Math.round(Number(terms.approvedAmount)));
    if (currentParticulars.loan_recommended !== amtStr) {
      currentParticulars.loan_recommended = amtStr;
      currentParticulars.loan_recommended_override = 'YES';
      currentParticulars.recommendation_reason = 'Sanctioned offer terms';
      changed = true;
    }
  }

  if (terms.tenureDays != null && Number(terms.tenureDays) > 0) {
    const tStr = String(Math.round(Number(terms.tenureDays)));
    if (currentParticulars.tenure_days !== tStr) {
      currentParticulars.tenure_days = tStr;
      currentParticulars.tenure_days_override = 'YES';
      changed = true;
    }
  }

  if (terms.roiPct != null && Number.isFinite(Number(terms.roiPct))) {
    const roiStr = String(Number(terms.roiPct));
    if (currentParticulars.roi_pct !== roiStr) {
      currentParticulars.roi_pct = roiStr;
      changed = true;
    }
  }

  if (terms.adminFeePct != null && Number.isFinite(Number(terms.adminFeePct))) {
    const feeStr = String(Number(terms.adminFeePct));
    if (currentParticulars.admin_fee_pct !== feeStr) {
      currentParticulars.admin_fee_pct = feeStr;
      changed = true;
    }
  }

  if (terms.disbursalDate != null) {
    const dStr = formatIsoDateOnly(terms.disbursalDate);
    if (dStr && currentParticulars.disbursal_date !== dStr) {
      currentParticulars.disbursal_date = dStr;
      changed = true;
    }
  }

  if (!changed) {
    return { cam: shapeCamRow(cam) };
  }

  const { calculateCam } = require('./camCalculationEngine');
  const calculated = calculateCam(currentParticulars, null, { honorRecommendedOverride: true });

  return saveCam(
    applicationId,
    {
      ...cam,
      particulars: calculated.particulars,
      calc_audit: calculated.fields,
    },
    adminId || cam.last_saved_by_admin_id,
    cam
  );
}

/**
 * Fast CAM open: current row + version metadata only (no snapshot_json).
 * Creates nothing on GET.
 */
async function getCam(applicationId) {
  const [cam, versions] = await Promise.all([
    getCamRow(applicationId),
    db.queryAll(
      `SELECT id, version_no, submitted_to_role, saved_by_admin_id, created_at
       FROM ${TABLES.APPLICATION_CAM_VERSIONS}
       WHERE application_id = ?
       ORDER BY version_no DESC
       LIMIT 20`,
      [applicationId]
    ),
  ]);

  if (!cam) {
    return emptyCamResponse(applicationId);
  }

  let shaped = shapeCamRow(cam);
  const particularsEmpty = Object.values(shaped.particulars || {}).every((v) => !v);

  // Fallback once: latest snapshot only if particulars_json is empty
  if (particularsEmpty && cam.latest_version_no > 0) {
    const latest = await db.query(
      `SELECT snapshot_json
       FROM ${TABLES.APPLICATION_CAM_VERSIONS}
       WHERE application_id = ? AND version_no = ?
       LIMIT 1`,
      [applicationId, cam.latest_version_no]
    );
    const snap = parseJsonMaybe(latest?.snapshot_json);
    if (snap?.particulars) {
      shaped.particulars = normalizeParticulars(snap.particulars);
    }
  }

  // If application is in post-offer or disbursed status, ensure CAM matches application terms & disbursal date
  try {
    const appRows = await db.queryAll(
      `SELECT la.application_status, la.approved_amount, la.tenure_days, la.applied_interest_rate_daily,
              la.fee_breakdown, d.disbursal_date AS punched_disbursal_date
       FROM ${TABLES.LOAN_APPLICATIONS} la
       LEFT JOIN ${TABLES.DISBURSEMENTS} d ON d.loan_application_id = la.id AND d.status = 'success'
       WHERE la.id = ?
       ORDER BY d.id DESC
       LIMIT 1`,
      [applicationId]
    );
    const appRow = appRows?.[0] || null;

    const postOfferStatuses = [
      'approved', 'offer_sent', 'offer_accepted', 'video_declaration_pending',
      'video_declaration_submitted', 'video_declaration_rejected', 'esign_pending',
      'esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed'
    ];

    if (appRow && postOfferStatuses.includes(String(appRow.application_status || '').toLowerCase())) {
      const appAmount = Number(appRow.approved_amount);
      const appTenure = Number(appRow.tenure_days);
      const camTenure = Number(shaped.particulars?.tenure_days);
      const camAmount = Number(shaped.particulars?.loan_recommended);
      const punchedDate = formatIsoDateOnly(appRow.punched_disbursal_date);
      const camDate = formatIsoDateOnly(shaped.particulars?.disbursal_date);

      const needsSync =
        (appTenure > 0 && camTenure !== appTenure) ||
        (appAmount > 0 && camAmount !== appAmount) ||
        (punchedDate && camDate !== punchedDate);

      if (needsSync) {
        let pfPct = null;
        try {
          const parsed = JSON.parse(appRow.fee_breakdown || '{}');
          const fee = parsed?._calculated?.fee_breakdown?.find((f) => f.fee_code === 'process_fee');
          if (fee?.fee_percent != null) pfPct = fee.fee_percent;
        } catch { /* noop */ }

        const synced = await syncCamFromLoanTerms(applicationId, {
          approvedAmount: appAmount > 0 ? appAmount : undefined,
          tenureDays: appTenure > 0 ? appTenure : undefined,
          roiPct: appRow.applied_interest_rate_daily != null ? appRow.applied_interest_rate_daily : undefined,
          adminFeePct: pfPct != null ? pfPct : undefined,
          disbursalDate: punchedDate || undefined,
        });

        if (synced?.cam) {
          shaped = synced.cam;
        }
      }
    }
  } catch (syncErr) {
    console.warn('[CAM] Auto-sync on getCam failed:', syncErr.message);
  }

  const versionList = (versions || []).map((v) => ({
    id: v.id,
    version_no: v.version_no,
    submitted_to_role: v.submitted_to_role,
    saved_by_admin_id: v.saved_by_admin_id,
    created_at: v.created_at,
  }));

  return { ...shaped, versions: versionList };
}

/** Lazy-load one version snapshot for audit view. */
async function getCamVersion(applicationId, versionId) {
  const row = await db.query(
    `SELECT id, application_id, version_no, submitted_to_role, saved_by_admin_id,
            created_at, snapshot_json
     FROM ${TABLES.APPLICATION_CAM_VERSIONS}
     WHERE application_id = ? AND id = ?
     LIMIT 1`,
    [applicationId, versionId]
  );
  if (!row) {
    const err = new Error('CAM version not found');
    err.statusCode = 404;
    throw err;
  }
  const snap = parseJsonMaybe(row.snapshot_json) || {};
  return {
    id: row.id,
    application_id: row.application_id,
    version_no: row.version_no,
    submitted_to_role: row.submitted_to_role,
    saved_by_admin_id: row.saved_by_admin_id,
    created_at: row.created_at,
    particulars: normalizeParticulars(snap.particulars || {}),
    checker_remarks: snap.checker_remarks || null,
    maker_remarks: snap.maker_remarks || null,
    decision_summary: snap.decision_summary || null,
    recommendation: snap.recommendation || null,
    risk_assessment: snap.risk_assessment || null,
  };
}

async function markCamSubmitted(applicationId, versionId, role) {
  await db.update(
    TABLES.APPLICATION_CAM,
    { last_submitted_version_id: versionId },
    'application_id = ?',
    [applicationId]
  );
  await db.update(
    TABLES.APPLICATION_CAM_VERSIONS,
    { submitted_to_role: role },
    'id = ?',
    [versionId]
  );
}

module.exports = {
  normalizeCamPayload,
  getOrCreateCam,
  getCamRow,
  saveCam,
  getCam,
  getCamVersion,
  markCamSubmitted,
  shapeCamRow,
  syncCamFromLoanTerms,
};
