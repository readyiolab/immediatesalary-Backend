const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { funnelCountsFromStatusMap } = require('../../../loan/services/journey/reportStageMap');
const { applyReportFilters } = require('../allocation/allocationHelper');

module.exports = {
  async getManagementFunnel(filters = {}) {
    const { extraJoin, extraWhere, params } = applyReportFilters(filters);

    const rows = await db.queryAll(
      `SELECT la.application_status, COUNT(*) AS total
       FROM ${TABLES.LOAN_APPLICATIONS} la
       JOIN ${TABLES.USERS} u ON u.id = la.user_id
       ${extraJoin}
       WHERE 1=1
       ${extraWhere}
       GROUP BY la.application_status`,
      params
    );

    const byStatus = {};
    let grand = 0;
    (rows || []).forEach((r) => {
      byStatus[r.application_status] = Number(r.total || 0);
      grand += Number(r.total || 0);
    });

    const stages = funnelCountsFromStatusMap(byStatus);

    return { stages, filters, total_applications: grand };
  },
};
