const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const {
  CREDIT_OPEN,
  CREDIT_POSITIVE_COMPLETED,
  CREDIT_REJECTED,
  CREDIT_VERIFICATION,
} = require('../../../loan/services/journey/reportStageMap');
const { applyReportFilters, listStaffByRole, listCities, inList } = require('../allocation/allocationHelper');

const OPEN_WORKLOAD = CREDIT_OPEN.concat(['recommended']);

module.exports = {
  async getCreditManagerPerformance(filters = {}) {
    const { extraJoin, extraWhere, params } = applyReportFilters(filters);

    const managers = await listStaffByRole('credit_manager');
    const stats = await db.queryAll(
      `SELECT
          la.credit_assigned_to AS manager_id,
          COUNT(*) AS allocated,
          SUM(CASE WHEN la.application_status IN (${inList(CREDIT_POSITIVE_COMPLETED)}) THEN 1 ELSE 0 END) AS completed,
          SUM(CASE WHEN la.application_status IN (${inList(CREDIT_REJECTED)}) THEN 1 ELSE 0 END) AS rejected,
          SUM(CASE WHEN la.application_status IN (${inList(CREDIT_OPEN)}) THEN 1 ELSE 0 END) AS pending,
          SUM(CASE WHEN la.application_status IN (${inList(CREDIT_VERIFICATION)})
                    AND (u.reference_verification_status IS NULL OR u.reference_verification_status != 'verified')
               THEN 1 ELSE 0 END) AS under_verification,
          SUM(CASE WHEN la.application_status IN (${inList(CREDIT_POSITIVE_COMPLETED)}) THEN 1 ELSE 0 END) AS moved_to_underwriting,
          SUM(CASE WHEN u.reference_verification_status = 'verified' THEN 1 ELSE 0 END) AS verification_completed,
          SUM(CASE WHEN la.application_status IN (${inList(OPEN_WORKLOAD)}) THEN 1 ELSE 0 END) AS current_workload,
          AVG(CASE
                WHEN la.application_status IN (${inList(CREDIT_POSITIVE_COMPLETED.concat(CREDIT_REJECTED))})
                  AND la.credit_assigned_at IS NOT NULL
                THEN TIMESTAMPDIFF(MINUTE, la.credit_assigned_at, COALESCE(la.updated_at, NOW())) / 60
                ELSE NULL
              END) AS avg_processing_hours
       FROM ${TABLES.LOAN_APPLICATIONS} la
       JOIN ${TABLES.USERS} u ON u.id = la.user_id
       ${extraJoin}
       WHERE la.credit_assigned_to IS NOT NULL AND la.credit_assigned_to > 0
       ${extraWhere}
       GROUP BY la.credit_assigned_to`,
      [
        ...CREDIT_POSITIVE_COMPLETED,
        ...CREDIT_REJECTED,
        ...CREDIT_OPEN,
        ...CREDIT_VERIFICATION,
        ...CREDIT_POSITIVE_COMPLETED,
        ...OPEN_WORKLOAD,
        ...CREDIT_POSITIVE_COMPLETED,
        ...CREDIT_REJECTED,
        ...params,
      ]
    );

    const byId = Object.fromEntries((stats || []).map((s) => [String(s.manager_id), s]));
    const rows = (managers || [])
      .filter((m) => !filters.creditManagerId || Number(m.id) === Number(filters.creditManagerId))
      .map((m) => {
        const s = byId[String(m.id)] || {};
        const allocated = Number(s.allocated || 0);
        const completed = Number(s.completed || 0);
        return {
          id: m.id,
          full_name: m.full_name,
          email: m.email,
          status: m.status,
          allocated,
          pending: Number(s.pending || 0),
          completed,
          rejected: Number(s.rejected || 0),
          under_verification: Number(s.under_verification || 0),
          in_progress: Number(s.under_verification || 0),
          moved_to_underwriting: Number(s.moved_to_underwriting || 0),
          verification_completed: Number(s.verification_completed || 0),
          verification: Number(s.verification_completed || 0),
          completion_percent: allocated ? Math.round((completed / allocated) * 10000) / 100 : 0,
          avg_processing_hours: s.avg_processing_hours != null
            ? Math.round(Number(s.avg_processing_hours) * 10) / 10
            : 0,
          current_workload: Number(s.current_workload || 0),
        };
      });

    return {
      managers: rows,
      cities: await listCities(),
      filters,
    };
  },
};
