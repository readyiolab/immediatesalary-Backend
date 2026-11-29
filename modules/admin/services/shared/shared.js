const db = require('../../../../config/database');
const bcrypt = require('bcryptjs');
const moment = require('moment');
const { maskMobile, maskEmail, maskPAN, maskAccountNumber, generateUUID, calculateLoanDetails } = require('../../../../utils/common/helpers');
const { generateAccessToken, generateRefreshToken } = require('../../../../utils/auth/jwtHelper');
const queryLib = require('../../../../utils/infra/queryLib');
const {
  sendLoanApprovalEmail,
  sendDisbursementEmail,
  sendApplicationReceivedEmail,
  sendDocumentReceivedEmail,
  sendSanctionLetterEmail,
  sendEsignPendingEmail,
  sendPaymentReceivedEmail,
  sendLoanClosureEmail,
  sendOfferAcceptedEmail,
  sendVideoDeclarationVerifiedEmail,
  sendVideoDeclarationRejectedEmail,
  sendEsignCompletedEmail,
  sendLoanDisbursedEmail
} = require('../../../../services/notification/notificationService');
const ledgerService = require('../../../../services/finance/ledgerService');
const eventService = require('../../../../services/audit/eventService');
const rabbitmqService = require('../../../../services/infra/rabbitmqService');
const { MESSAGE_TYPES } = require('../../../../config/queues');

const TABLES = require('../../../../config/tables');
const { APPLICATION_STATUS, REPAYMENT_STATUS, ADMIN_STATUS } = require('../../../../config/constants');

async function logAdminActivity(adminId, actionType, targetTable, targetId, targetUserId, oldData, newData, ipAddress = null) {
  await db.insert(TABLES.ADMIN_ACTIVITY_LOGS, {
    admin_id: adminId,
    action_type: actionType,
    target_table: targetTable,
    target_id: targetId,
    target_user_id: targetUserId,
    old_data: oldData ? JSON.stringify(oldData) : null,
    new_data: newData ? JSON.stringify(newData) : null,
    ip_address: ipAddress
  });

  if (
    targetTable === TABLES.LOAN_APPLICATIONS &&
    (actionType === 'UPDATE_LOAN_STATUS' || actionType === 'FINALIZE_DISBURSEMENT')
  ) {
    try {
      const statusAuditService = require('../../../loan/services/journey/statusAuditService');
      await statusAuditService.logApplicationStatusChange({
        applicationId: targetId,
        previousStatus: oldData?.status || oldData?.application_status || null,
        newStatus:
          newData?.status ||
          newData?.application_status ||
          (actionType === 'FINALIZE_DISBURSEMENT' ? 'disbursed' : 'unknown'),
        adminId,
        reason: newData?.admin_remarks || newData?.rejectionReason || null,
        metadata: { oldData, newData, ipAddress, actionType },
      });
    } catch (auditErr) {
      console.error('[Audit:Error] Status audit log failed:', auditErr.message);
    }
  }
}

/** Batch insert admin activity rows (single round-trip). */
async function logAdminActivityBatch(entries) {
  if (!entries?.length) return;
  const placeholders = entries.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(',');
  const params = entries.flatMap((e) => [
    e.adminId,
    e.actionType,
    e.targetTable,
    e.targetId,
    e.targetUserId ?? null,
    e.oldData ? JSON.stringify(e.oldData) : null,
    e.newData ? JSON.stringify(e.newData) : null,
    e.ipAddress ?? null,
  ]);
  await db.insertAll(
    `INSERT INTO ${TABLES.ADMIN_ACTIVITY_LOGS} (admin_id, action_type, target_table, target_id, target_user_id, old_data, new_data, ip_address) VALUES ${placeholders}`,
    params
  );
}

function formatPagination(page, limit, total) {
  return {
    page: parseInt(page),
    limit: parseInt(limit),
    total,
    totalPages: Math.ceil(total / limit)
  };
}

module.exports = {
  db, bcrypt, moment,
  maskMobile, maskEmail, maskPAN, maskAccountNumber, generateUUID, calculateLoanDetails,
  generateAccessToken, generateRefreshToken,
  sendLoanApprovalEmail, sendDisbursementEmail, sendApplicationReceivedEmail,
  sendDocumentReceivedEmail, sendSanctionLetterEmail, sendEsignPendingEmail,
  sendPaymentReceivedEmail, sendLoanClosureEmail, sendOfferAcceptedEmail,
  sendVideoDeclarationVerifiedEmail, sendVideoDeclarationRejectedEmail,
  sendEsignCompletedEmail, sendLoanDisbursedEmail,
  ledgerService, eventService, rabbitmqService, MESSAGE_TYPES,
  TABLES, REPAYMENT_STATUS, ADMIN_STATUS, APPLICATION_STATUS,
  logAdminActivity, logAdminActivityBatch, formatPagination, queryLib
};
