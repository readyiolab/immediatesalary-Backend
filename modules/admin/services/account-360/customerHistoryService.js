const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { maskMobile, maskPAN } = require('../../../../utils/common/helpers');
const { isPanQuery, isCustomerCodeQuery, publicLoanRef } = require('../../../../utils/identity/customerIdentity');
const { hideCustomerMobile, isCreditManager, isSuperAdmin } = require('../../../../utils/identity/staffPii');
const s3Service = require('../../../../services/infra/s3Service');

const CREDIT_OPEN = [
  'submitted',
  'under_review',
  'pending_eligibility',
  'pending_pd',
  'recommended',
];

async function resolveCustomerUserId(query) {
  const q = String(query || '').trim();
  if (!q) return null;

  if (isCustomerCodeQuery(q)) {
    const user = await db.select(TABLES.USERS, 'id', 'customer_code = ?', [q.toUpperCase()]);
    return user?.id || null;
  }

  if (isPanQuery(q)) {
    const profile = await db.select(TABLES.USER_PROFILES, 'user_id', 'pancard = ?', [q.toUpperCase()]);
    return profile?.user_id || null;
  }

  const upper = q.toUpperCase();
  const [byLead, byLan] = await Promise.all([
    db.select(TABLES.LOAN_APPLICATIONS, 'user_id', 'lead_id = ?', [upper]),
    db.select(TABLES.LOAN_APPLICATIONS, 'user_id', 'loan_account_number = ?', [upper]),
  ]);

  return byLead?.user_id || byLan?.user_id || null;
}

function mapLead(row, staff) {
  return {
    id: row.id,
    lead_id: row.lead_id,
    lead_seq: row.lead_seq,
    loan_account_number: row.loan_account_number || null,
    application_number: publicLoanRef(row),
    application_status: row.application_status,
    city: row.city || null,
    principal_amount: row.principal_amount,
    approved_amount: row.approved_amount,
    created_at: row.created_at,
    submitted_at: row.submitted_at,
    disbursed_at: row.disbursed_at,
    assigned_to: row.assigned_to,
    assigned_admin_name: row.assigned_admin_name,
    credit_assigned_to: row.credit_assigned_to,
    credit_admin_name: row.credit_admin_name,
    locked_by: row.locked_by,
    locked_at: row.locked_at,
    locked_admin_name: row.locked_admin_name,
    reference_verification_status: row.app_ref_status,
  };
}

module.exports = {
  async lookupCustomerHistory(query, staff = {}) {
    const userId = await resolveCustomerUserId(query);
    if (!userId) {
      const err = new Error('No customer found for that Customer ID, PAN, Lead ID, or Loan Account ID');
      err.statusCode = 404;
      throw err;
    }

    if (isCreditManager(staff) && !isSuperAdmin(staff)) {
      const owned = await db.query(
        `SELECT id FROM ${TABLES.LOAN_APPLICATIONS}
         WHERE user_id = ? AND credit_assigned_to = ?
         LIMIT 1`,
        [userId, staff.id]
      );
      if (!owned) {
        const err = new Error('You can only view customers assigned to you');
        err.statusCode = 403;
        throw err;
      }
    }

    const [customer, leads, references, callLogs] = await Promise.all([
      db.query(
        `SELECT u.id, u.customer_code, u.uuid, u.mobile, u.email, u.reference_verification_status,
                u.created_at, up.full_name, up.pancard, up.pancard_verified, up.city, up.state,
                up.pincode, up.dob, up.gender, up.personal_email, up.company_name
         FROM ${TABLES.USERS} u
         LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
         WHERE u.id = ?`,
        [userId]
      ),
      db.queryAll(
        `SELECT la.id, la.lead_id, la.lead_seq, la.loan_account_number,
                la.application_status, la.principal_amount, la.approved_amount,
                la.created_at, la.submitted_at, la.disbursed_at,
                la.assigned_to, la.credit_assigned_to, la.locked_by, la.locked_at,
                up.city,
                tele.full_name AS assigned_admin_name,
                cm.full_name AS credit_admin_name,
                locker.full_name AS locked_admin_name,
                ref_agg.app_ref_status
         FROM ${TABLES.LOAN_APPLICATIONS} la
         LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
         LEFT JOIN ${TABLES.ADMINS} tele ON tele.id = la.assigned_to
         LEFT JOIN ${TABLES.ADMINS} cm ON cm.id = la.credit_assigned_to
         LEFT JOIN ${TABLES.ADMINS} locker ON locker.id = la.locked_by
         LEFT JOIN (
           SELECT loan_application_id,
                  SUBSTRING_INDEX(
                    GROUP_CONCAT(
                      verification_status
                      ORDER BY CASE verification_status
                        WHEN 'verified' THEN 0
                        WHEN 'failed' THEN 1
                        ELSE 2
                      END
                      SEPARATOR ','
                    ),
                    ',',
                    1
                  ) AS app_ref_status
           FROM ${TABLES.REFERENCE_DETAILS}
           WHERE user_id = ?
           GROUP BY loan_application_id
         ) ref_agg ON ref_agg.loan_application_id = la.id
         WHERE la.user_id = ?
         ORDER BY la.lead_seq ASC, la.created_at ASC`,
        [userId, userId]
      ),
      db.queryAll(
        `SELECT id, loan_application_id, reference_name, reference_mobile, relationship,
                reference_type, verification_status, verified_at, verified_by
         FROM ${TABLES.REFERENCE_DETAILS}
         WHERE user_id = ?
         ORDER BY id ASC`,
        [userId]
      ),
      db.queryAll(
        `SELECT cl.id, cl.call_status, cl.remarks, cl.recording_url, cl.recording_key, cl.created_at, cl.application_id, cl.reference_id,
                a.full_name AS admin_name, rd.reference_name
         FROM ${TABLES.CALL_LOGS} cl
         LEFT JOIN ${TABLES.ADMINS} a ON a.id = cl.admin_id
         LEFT JOIN ${TABLES.REFERENCE_DETAILS} rd ON rd.id = cl.reference_id
         WHERE cl.user_id = ?
         ORDER BY cl.id DESC
         LIMIT 50`,
        [userId]
      ),
    ]);

    const hideMobile = hideCustomerMobile(staff);
    const maskPanValue = !isSuperAdmin(staff);
    return {
      customer: {
        id: customer.id,
        customer_code: customer.customer_code,
        full_name: customer.full_name,
        mobile: hideMobile ? maskMobile(customer.mobile) : customer.mobile,
        email: customer.personal_email || customer.email,
        pancard: customer.pancard
          ? (maskPanValue ? maskPAN(String(customer.pancard)) : customer.pancard)
          : null,
        pancard_verified: customer.pancard_verified,
        city: customer.city,
        state: customer.state,
        pincode: customer.pincode,
        dob: customer.dob,
        gender: customer.gender,
        company_name: customer.company_name,
        reference_verification_status: customer.reference_verification_status,
        created_at: customer.created_at,
      },
      leads: (leads || []).map((row) => mapLead(row, staff)),
      references: references || [],
      callLogs: (callLogs || []).map((log) => {
        const stored = log.recording_key || log.recording_url;
        return {
          ...log,
          recording_url: stored
            ? s3Service.resolveAccessibleUrl(stored, { category: 'call-recordings' })
            : null,
        };
      }),
      summary: {
        total_leads: (leads || []).length,
        total_loan_accounts: (leads || []).filter((l) => l.loan_account_number).length,
        open_leads: (leads || []).filter((l) => CREDIT_OPEN.includes(l.application_status)).length,
      },
    };
  },

  async lookupExistingCustomer({ mobile, pancard }) {
    const clauses = [];
    const params = [];
    if (mobile) {
      clauses.push(`u.mobile = ? OR up.mobile = ?`);
      params.push(mobile, mobile);
    }
    if (pancard) {
      clauses.push(`up.pancard = ?`);
      params.push(String(pancard).toUpperCase());
    }
    if (!clauses.length) return null;

    const row = await db.query(
      `SELECT u.id, u.customer_code, u.mobile, up.full_name, up.pancard, up.city,
              (SELECT la.id FROM ${TABLES.LOAN_APPLICATIONS} la
               WHERE la.user_id = u.id
                 AND la.application_status NOT IN ('closed','rejected','cancelled','offer_rejected','defaulted')
               ORDER BY la.id DESC LIMIT 1) AS active_application_id,
              (SELECT la.lead_id FROM ${TABLES.LOAN_APPLICATIONS} la
               WHERE la.user_id = u.id
               ORDER BY la.id DESC LIMIT 1) AS latest_lead_id,
              (SELECT la.locked_by FROM ${TABLES.LOAN_APPLICATIONS} la
               WHERE la.user_id = u.id
                 AND la.application_status NOT IN ('closed','rejected','cancelled','offer_rejected','defaulted')
               ORDER BY la.id DESC LIMIT 1) AS locked_by,
              (SELECT a.full_name FROM ${TABLES.LOAN_APPLICATIONS} la
               LEFT JOIN ${TABLES.ADMINS} a ON a.id = la.locked_by
               WHERE la.user_id = u.id
                 AND la.application_status NOT IN ('closed','rejected','cancelled','offer_rejected','defaulted')
               ORDER BY la.id DESC LIMIT 1) AS locked_admin_name
       FROM ${TABLES.USERS} u
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = u.id
       WHERE ${clauses.join(' OR ')}
       LIMIT 1`,
      params
    );
    return row || null;
  },
};
