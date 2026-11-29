const adminAuthController = require('./adminAuthController');
const adminApplicationController = require('./adminApplicationController');
const adminFinanceController = require('./adminFinanceController');
const adminOpsController = require('./adminOpsController');
const adminCreditOpsController = require('./adminCreditOpsController');
const adminAccount360Controller = require('./adminAccount360Controller');
const staffSecurityController = require('./staffSecurityController');
const fraudReviewController = require('./fraudReviewController');
const blockedIdentifierController = require('./blockedIdentifierController');

Object.assign(
  exports,
  adminAuthController,
  adminApplicationController,
  adminFinanceController,
  adminOpsController,
  adminCreditOpsController,
  adminAccount360Controller,
  staffSecurityController,
  fraudReviewController,
  blockedIdentifierController
);
