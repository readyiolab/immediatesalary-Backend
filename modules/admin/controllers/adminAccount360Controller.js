const account360Service = require('../services/account-360/account360Service');
const collectionService = require('../../collection/services/collectionService');
const partPaymentService = require('../../loan/services/repayment/partPaymentService');
const {
  issueNocForApplication,
  reissueNocForApplication,
} = require('../../loan/services/closure/nocScheduleService');
const { resolveApplicationRef } = require('../../../utils/loan/resolveApplicationRef');
const {
  successResponse,
  sendServiceError,
  assertStaffAppAccess,
} = require('./adminControllerShared');
const { clearCache } = require('../../../middleware/cacheMiddleware');
const {
  isSettlementChecker,
  isSettlementMaker,
  isCollectionPunchMaker,
} = require('../../collection/utils/settlementAuth');
const penaltyWaiverService = require('../../collection/services/penaltyWaiverService');

async function resolveAccountRef(req) {
  const ref = req.params.accountRef;
  const applicationId = await resolveApplicationRef(ref);
  await assertStaffAppAccess(req, applicationId);
  return applicationId;
}

exports.getAccount360 = async (req, res) => {
  try {
    const data = await account360Service.composeAccount360(req.params.accountRef, req.user);
    return successResponse(res, 'Account 360 fetched', data);
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.createAccountPtp = async (req, res) => {
  try {
    const applicationId = await resolveAccountRef(req);
    const meta = await account360Service.loadApplicationMeta(applicationId);
    if (!meta) {
      return res.status(404).json({ status: 0, message: 'Account not found' });
    }
    const { promiseDate, promiseAmount, remarks } = req.body;
    if (!promiseDate || !promiseAmount) {
      return res.status(400).json({ status: 0, message: 'promiseDate and promiseAmount are required' });
    }
    const result = await collectionService.recordPTP({
      loanApplicationId: applicationId,
      userId: meta.user_id,
      adminId: req.user.id,
      promiseDate,
      promiseAmount,
      remarks,
    });
    await clearCache('admin_shared');
    return successResponse(res, 'PTP recorded', result);
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.recordAccountPartPayment = async (req, res) => {
  try {
    const applicationId = await resolveAccountRef(req);
    const { amount, paymentDate, paymentMode, referenceNo, remarks } = req.body;
    const result = await partPaymentService.recordPartPayment(applicationId, req.user.id, {
      amount,
      paymentDate,
      paymentMode,
      referenceNo,
      remarks,
    });
    await clearCache('admin_shared');
    return successResponse(res, 'Part payment recorded', result);
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.requestAccountSettlement = async (req, res) => {
  try {
    const applicationId = await resolveAccountRef(req);
    const meta = await account360Service.loadApplicationMeta(applicationId);
    if (!meta) {
      return res.status(404).json({ status: 0, message: 'Account not found' });
    }
    const details = await collectionService.getLoanSettlementDetails(applicationId);
    const { proposedAmount, reason } = req.body;
    if (!proposedAmount) {
      return res.status(400).json({ status: 0, message: 'proposedAmount is required' });
    }
    const result = await collectionService.requestSettlement({
      loanApplicationId: applicationId,
      userId: meta.user_id,
      adminId: req.user.id,
      originalDue: details.totalOutstanding,
      proposedAmount,
      reason: reason || '',
    });
    await clearCache('admin_shared');
    return successResponse(res, 'Settlement request submitted', result);
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.recordAccountSettlementPayment = async (req, res) => {
  try {
    await resolveAccountRef(req);
    const { settlementId } = req.params;
    const { amountPaid, paymentMode } = req.body;
    const result = await collectionService.recordSettlementPayment(settlementId, {
      amountPaid,
      paymentMode: paymentMode || 'cash',
      adminId: req.user.id,
    });
    await clearCache('admin_shared');
    return successResponse(res, result.message || 'Settlement payment recorded', result);
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.actionAccountSettlement = async (req, res) => {
  try {
    const roleCode = req.user?.role_code || req.user?.role;
    if (!isSettlementChecker(roleCode)) {
      return res.status(403).json({
        status: 0,
        message: 'Only Operations Manager or Super Admin can approve or reject settlements',
      });
    }
    await resolveAccountRef(req);
    const { settlementId } = req.params;
    const { action, remarks } = req.body;
    if (!['approved', 'rejected'].includes(action)) {
      return res.status(400).json({ status: 0, message: 'Action must be approved or rejected' });
    }
    const result = await collectionService.approveSettlement(
      settlementId,
      req.user.id,
      remarks,
      action,
      roleCode
    );
    await clearCache('admin_shared');
    return successResponse(res, `Settlement ${action}`, result);
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.requestAccountPenaltyWaiver = async (req, res) => {
  try {
    const roleCode = req.user?.role_code || req.user?.role;
    if (!isCollectionPunchMaker(roleCode)) {
      return res.status(403).json({
        status: 0,
        message: 'You do not have permission to request a penalty waiver',
      });
    }
    const applicationId = await resolveAccountRef(req);
    const { agreedSettlementAmount, reason, approvalReference, approvalProofUrl } = req.body;
    const result = await penaltyWaiverService.requestPenaltyWaiver({
      loanApplicationId: applicationId,
      adminId: req.user.id,
      agreedSettlementAmount,
      reason,
      approvalReference,
      approvalProofUrl,
    });
    await clearCache('admin_shared');
    try {
      require('../../collection/services/collectionApprovalSummaryService').notifyApprovalsChanged();
    } catch (_) {
      /* non-fatal */
    }
    return successResponse(res, 'Penalty waiver request submitted', result);
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.actionAccountPenaltyWaiver = async (req, res) => {
  try {
    const roleCode = req.user?.role_code || req.user?.role;
    if (!isSettlementChecker(roleCode)) {
      return res.status(403).json({
        status: 0,
        message: 'Only Operations Manager or Super Admin can approve or reject penalty waivers',
      });
    }
    await resolveAccountRef(req);
    const { waiverId } = req.params;
    const { action, remarks } = req.body;
    if (!['approved', 'rejected'].includes(action)) {
      return res.status(400).json({ status: 0, message: 'Action must be approved or rejected' });
    }
    const result = await penaltyWaiverService.actionPenaltyWaiver(
      waiverId,
      req.user.id,
      action,
      remarks,
      roleCode
    );
    await clearCache('admin_shared');
    try {
      require('../../collection/services/collectionApprovalSummaryService').notifyApprovalsChanged();
    } catch (_) {
      /* non-fatal */
    }
    return successResponse(res, `Penalty waiver ${action}`, result);
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.addAccountRemark = async (req, res) => {
  try {
    const applicationId = await resolveAccountRef(req);
    const meta = await account360Service.composeAccount360(req.params.accountRef, req.user);
    const { remark, remarkType, nextFollowUpDate } = req.body;
    if (!remark) {
      return res.status(400).json({ status: 0, message: 'remark is required' });
    }
    const result = await collectionService.addCollectionRemark({
      loanApplicationId: applicationId,
      userId: meta.customer.userId,
      adminId: req.user.id,
      remark,
      remarkType: remarkType || 'general',
      nextFollowUpDate,
    });
    await clearCache('admin_shared');
    return successResponse(res, 'Remark added', result);
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.issueAccountNoc = async (req, res) => {
  try {
    const applicationId = await resolveAccountRef(req);
    const result = await issueNocForApplication(applicationId, { sendEmail: true, onlyIfNotIssued: true });
    await clearCache('admin_shared');
    return successResponse(res, 'NOC generated', {
      nocUrl: result.nocUrl,
      nocNumber: result.nocNumber,
      totalPaid: result.totalPaid,
    });
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.reissueAccountNoc = async (req, res) => {
  try {
    const applicationId = await resolveAccountRef(req);
    const result = await reissueNocForApplication(applicationId);
    await clearCache('admin_shared');
    return successResponse(res, 'NOC regenerated', {
      nocUrl: result.nocUrl,
      nocNumber: result.nocNumber,
      totalPaid: result.totalPaid,
    });
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.reissueAccountSettlementLetter = async (req, res) => {
  try {
    const applicationId = await resolveAccountRef(req);
    const { reissueSettlementLetter } = require('../../loan/services/closure/settlementLetterService');
    const result = await reissueSettlementLetter(applicationId);
    await clearCache('admin_shared');
    return successResponse(res, 'Settlement letter regenerated', {
      letterUrl: result.letterUrl,
      letterNumber: result.letterNumber,
      amounts: result.amounts,
      emailed: result.emailed,
    });
  } catch (err) {
    return sendServiceError(res, err);
  }
};

exports.updateAccountPtpStatus = async (req, res) => {
  try {
    await resolveAccountRef(req);
    const { ptpId } = req.params;
    const { status, remarks } = req.body;
    const result = await collectionService.updatePTPStatus(ptpId, status, remarks, req.user.id);
    await clearCache('admin_shared');
    return successResponse(res, 'PTP updated', result);
  } catch (err) {
    return sendServiceError(res, err);
  }
};
