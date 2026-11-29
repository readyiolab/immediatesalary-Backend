const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const { UNDERWRITER_OPEN } = require('../../../loan/services/journey/reportStageMap');
const { applyReportFilters, listStaffByRole, listCities, inList } = require('../allocation/allocationHelper');

const OFFER_SENT_PLUS = [
  'offer_sent', 'offer_accepted', 'video_declaration_pending', 'video_declaration_submitted',
  'esign_pending', 'esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed',
];
const OFFER_ACCEPTED_PLUS = OFFER_SENT_PLUS.filter((s) => s !== 'offer_sent');
const VIDEO_DECL = ['video_declaration_pending', 'video_declaration_submitted', 'video_declaration_rejected', 'esign_pending', 'esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed'];
const VIDEO_VERIFIED = ['esign_pending', 'esign_completed', 'mandate_pending', 'payment_pending', 'disbursed', 'closed'];
const OPS_PLUS = [
  'video_declaration_submitted',
  'esign_pending',
  'esign_completed',
  'mandate_pending',
  'payment_pending',
  'disbursed',
  'closed',
];

module.exports = {
  async getUnderwriterPerformance(filters = {}) {
    const { extraJoin, extraWhere, params } = applyReportFilters(filters);

    const staff = await listStaffByRole('underwriter');
    const stats = await db.queryAll(
      `SELECT
          la.underwriter_assigned_to AS staff_id,
          COUNT(*) AS received,
          SUM(CASE WHEN la.underwriter_assigned_to IS NOT NULL THEN 1 ELSE 0 END) AS assigned,
          SUM(CASE WHEN la.application_status IN ('recommended', 'approved') THEN 1 ELSE 0 END) AS offer_prep,
          SUM(CASE WHEN la.application_status IN (${inList(OFFER_SENT_PLUS)}) THEN 1 ELSE 0 END) AS offer_sent,
          SUM(CASE WHEN la.application_status IN (${inList(OFFER_ACCEPTED_PLUS)}) THEN 1 ELSE 0 END) AS offer_accepted,
          SUM(CASE WHEN la.application_status IN (${inList(VIDEO_DECL)}) THEN 1 ELSE 0 END) AS video_declaration,
          SUM(CASE WHEN la.application_status IN (${inList(VIDEO_VERIFIED)}) THEN 1 ELSE 0 END) AS video_verified,
          SUM(CASE WHEN la.application_status IN (${inList(OPS_PLUS)}) THEN 1 ELSE 0 END) AS moved_to_operations,
          SUM(CASE WHEN la.application_status IN (${inList(UNDERWRITER_OPEN)}) THEN 1 ELSE 0 END) AS current_workload
       FROM ${TABLES.LOAN_APPLICATIONS} la
       JOIN ${TABLES.USERS} u ON u.id = la.user_id
       ${extraJoin}
       WHERE la.underwriter_assigned_to IS NOT NULL AND la.underwriter_assigned_to > 0
       ${extraWhere}
       GROUP BY la.underwriter_assigned_to`,
      [...OFFER_SENT_PLUS, ...OFFER_ACCEPTED_PLUS, ...VIDEO_DECL, ...VIDEO_VERIFIED, ...OPS_PLUS, ...UNDERWRITER_OPEN, ...params]
    );

    const byId = Object.fromEntries((stats || []).map((s) => [String(s.staff_id), s]));
    const rows = (staff || [])
      .filter((m) => !filters.underwriterId || Number(m.id) === Number(filters.underwriterId))
      .map((m) => {
        const s = byId[String(m.id)] || {};
        const received = Number(s.received || 0);
        const offerSent = Number(s.offer_sent || 0);
        return {
          id: m.id,
          full_name: m.full_name,
          email: m.email,
          status: m.status,
          received,
          assigned: Number(s.assigned || 0),
          offer_prep: Number(s.offer_prep || 0),
          offer_sent: offerSent,
          offer_accepted: Number(s.offer_accepted || 0),
          video_declaration: Number(s.video_declaration || 0),
          video_verified: Number(s.video_verified || 0),
          moved_to_operations: Number(s.moved_to_operations || 0),
          current_workload: Number(s.current_workload || 0),
          completion_percent: received ? Math.round((offerSent / received) * 10000) / 100 : 0,
        };
      });

    return { underwriters: rows, cities: await listCities(), filters };
  },
};
