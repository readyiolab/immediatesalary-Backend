const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { TELECALLER_OPEN } = require('../../../loan/services/journey/reportStageMap');
const { applyReportFilters, listStaffByRole, listCities, inList } = require('../allocation/allocationHelper');

const SUCCESS_CALLS = ['connected', 'verified'];
const FAIL_CALLS = ['busy', 'not_reachable', 'wrong_number', 'not_interested', 'failed'];

module.exports = {
  async getTelecallerPerformance(filters = {}) {
    const { extraJoin, extraWhere, params } = applyReportFilters(filters);

    const staff = await listStaffByRole('telecaller');
    const stats = await db.queryAll(
      `SELECT
          la.assigned_to AS staff_id,
          COUNT(*) AS allocated,
          SUM(CASE WHEN la.application_started_at IS NOT NULL OR la.first_contact_at IS NOT NULL THEN 1 ELSE 0 END) AS started,
          SUM(CASE WHEN la.application_completed_at IS NOT NULL
                    OR la.application_status NOT IN (${inList(TELECALLER_OPEN)}) THEN 1 ELSE 0 END) AS completed,
          SUM(CASE WHEN la.application_status IN (${inList(TELECALLER_OPEN)})
                    AND la.abandoned_at IS NULL THEN 1 ELSE 0 END) AS pending,
          SUM(CASE WHEN la.abandoned_at IS NOT NULL THEN 1 ELSE 0 END) AS abandoned,
          SUM(CASE WHEN la.application_status IN (${inList(TELECALLER_OPEN)}) AND la.abandoned_at IS NULL THEN 1 ELSE 0 END) AS current_workload,
          AVG(CASE
                WHEN la.application_completed_at IS NOT NULL AND la.assigned_at IS NOT NULL
                THEN TIMESTAMPDIFF(MINUTE, la.assigned_at, la.application_completed_at) / 60
                ELSE NULL
              END) AS avg_completion_hours
       FROM ${TABLES.LOAN_APPLICATIONS} la
       JOIN ${TABLES.USERS} u ON u.id = la.user_id
       ${extraJoin}
       WHERE la.assigned_to IS NOT NULL AND la.assigned_to > 0
       ${extraWhere}
       GROUP BY la.assigned_to`,
      [...TELECALLER_OPEN, ...TELECALLER_OPEN, ...TELECALLER_OPEN, ...params]
    );

    const calls = await db.queryAll(
      `SELECT cl.admin_id AS staff_id,
              SUM(CASE WHEN cl.call_status IN (${inList(SUCCESS_CALLS)}) THEN 1 ELSE 0 END) AS successful_contacts,
              SUM(CASE WHEN cl.call_status IN (${inList(FAIL_CALLS)}) THEN 1 ELSE 0 END) AS unsuccessful_contacts
       FROM ${TABLES.CALL_LOGS} cl
       JOIN ${TABLES.LOAN_APPLICATIONS} la ON la.id = cl.application_id
       JOIN ${TABLES.USERS} u ON u.id = la.user_id
       ${extraJoin}
       WHERE cl.admin_id IS NOT NULL
       ${extraWhere}
       GROUP BY cl.admin_id`,
      [...SUCCESS_CALLS, ...FAIL_CALLS, ...params]
    );

    const byId = Object.fromEntries((stats || []).map((s) => [String(s.staff_id), s]));
    const callsById = Object.fromEntries((calls || []).map((s) => [String(s.staff_id), s]));

    const rows = (staff || [])
      .filter((m) => !filters.telecallerId || Number(m.id) === Number(filters.telecallerId))
      .map((m) => {
        const s = byId[String(m.id)] || {};
        const c = callsById[String(m.id)] || {};
        const allocated = Number(s.allocated || 0);
        const completed = Number(s.completed || 0);
        return {
          id: m.id,
          full_name: m.full_name,
          email: m.email,
          status: m.status,
          allocated,
          started: Number(s.started || 0),
          completed,
          pending: Number(s.pending || 0),
          abandoned: Number(s.abandoned || 0),
          successful_contacts: Number(c.successful_contacts || 0),
          unsuccessful_contacts: Number(c.unsuccessful_contacts || 0),
          completion_percent: allocated ? Math.round((completed / allocated) * 10000) / 100 : 0,
          avg_completion_hours: s.avg_completion_hours != null
            ? Math.round(Number(s.avg_completion_hours) * 10) / 10
            : 0,
          current_workload: Number(s.current_workload || 0),
        };
      });

    return { telecallers: rows, cities: await listCities(), filters };
  },
};
