const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { OPS_OPEN, OPS_ROLE_CODES } = require('../../../loan/services/journey/reportStageMap');
const { applyReportFilters, listStaffByRole, listCities, inList } = require('../allocation/allocationHelper');

const SIGN_INIT = ['esign_pending', 'esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed'];
const SIGN_DONE = ['esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed'];
const MANDATE_INIT = ['mandate_pending', 'payment_pending', 'disbursed', 'closed'];
const MANDATE_DONE = ['payment_pending', 'disbursed', 'closed'];
const DISB_INIT = ['payment_pending', 'disbursed', 'closed'];
const DISB_DONE = ['disbursed', 'closed'];
const FAILED = ['rejected', 'offer_rejected', 'cancelled', 'video_declaration_rejected'];

module.exports = {
  async getOperationsPerformance(filters = {}) {
    const { extraJoin, extraWhere, params } = applyReportFilters(filters);

    const staff = await listStaffByRole(OPS_ROLE_CODES);
    const stats = await db.queryAll(
      `SELECT
          la.ops_assigned_to AS staff_id,
          COUNT(*) AS received,
          SUM(CASE WHEN la.application_status IN (${inList(SIGN_INIT)}) THEN 1 ELSE 0 END) AS sign_initiated,
          SUM(CASE WHEN la.application_status IN (${inList(SIGN_DONE)}) THEN 1 ELSE 0 END) AS sign_completed,
          SUM(CASE WHEN la.application_status IN (${inList(MANDATE_INIT)}) THEN 1 ELSE 0 END) AS emandate_initiated,
          SUM(CASE WHEN la.application_status IN (${inList(MANDATE_DONE)}) THEN 1 ELSE 0 END) AS emandate_completed,
          SUM(CASE WHEN la.application_status IN (${inList(DISB_INIT)}) THEN 1 ELSE 0 END) AS disbursal_initiated,
          SUM(CASE WHEN la.application_status IN (${inList(DISB_DONE)}) THEN 1 ELSE 0 END) AS disbursal_completed,
          SUM(CASE WHEN la.application_status IN (${inList(OPS_OPEN)}) THEN 1 ELSE 0 END) AS pending,
          SUM(CASE WHEN la.application_status IN (${inList(FAILED)}) THEN 1 ELSE 0 END) AS failed,
          COALESCE(SUM(CASE WHEN la.application_status IN (${inList(DISB_DONE)}) THEN COALESCE(la.disbursement_amount, la.approved_amount, 0) ELSE 0 END), 0) AS amount_disbursed
       FROM ${TABLES.LOAN_APPLICATIONS} la
       JOIN ${TABLES.USERS} u ON u.id = la.user_id
       ${extraJoin}
       WHERE la.ops_assigned_to IS NOT NULL AND la.ops_assigned_to > 0
       ${extraWhere}
       GROUP BY la.ops_assigned_to`,
      [...SIGN_INIT, ...SIGN_DONE, ...MANDATE_INIT, ...MANDATE_DONE, ...DISB_INIT, ...DISB_DONE, ...OPS_OPEN, ...FAILED, ...DISB_DONE, ...params]
    );

    const byId = Object.fromEntries((stats || []).map((s) => [String(s.staff_id), s]));
    const rows = (staff || [])
      .filter((m) => !filters.opsManagerId || Number(m.id) === Number(filters.opsManagerId))
      .map((m) => {
        const s = byId[String(m.id)] || {};
        const received = Number(s.received || 0);
        const completed = Number(s.disbursal_completed || 0);
        return {
          id: m.id,
          full_name: m.full_name,
          email: m.email,
          status: m.status,
          received,
          sign_initiated: Number(s.sign_initiated || 0),
          sign_completed: Number(s.sign_completed || 0),
          emandate_initiated: Number(s.emandate_initiated || 0),
          emandate_completed: Number(s.emandate_completed || 0),
          disbursal_initiated: Number(s.disbursal_initiated || 0),
          disbursal_completed: completed,
          pending: Number(s.pending || 0),
          failed: Number(s.failed || 0),
          amount_disbursed: Number(s.amount_disbursed || 0),
          current_workload: Number(s.pending || 0),
          completion_percent: received ? Math.round((completed / received) * 10000) / 100 : 0,
        };
      });

    return { managers: rows, cities: await listCities(), filters };
  },
};
