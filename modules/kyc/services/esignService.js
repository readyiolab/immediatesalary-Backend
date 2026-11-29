const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const digitapEsignService = require('../../../services/kyc/digitapEsignService');
const digioService = require('../../../services/kyc/digioService');
const {
    resolveDigioSigningUrl,
    resolveDigioGatewayUrl,
    isDigioDocumentSigned,
} = require('../../../services/kyc/digioService');
const pdfService = require('../../../services/infra/pdfService');
const { getCombinedLoanTemplate } = require('../../../templates/combinedLoanTemplate');
const { calculateLoanDetails, getDbTimestamp } = require('../../../utils/common/helpers');
const moment = require('moment');
const s3Service = require('../../../services/infra/s3Service');
const { APPLICATION_STATUS, STEP_STATUS } = require('../../../config/constants');
const loanService = require('../../loan/services/application/loanService');
const notificationService = require('../../../services/notification/notificationService');
const { publicLoanRef, digioReferenceId } = require('../../../utils/identity/customerIdentity');
const config = require('../../../config/dotenvConfig');

/** New e-sign via Digio when Digio is live and Digitap Digi-Sign is not. */
function useDigioEsign() {
    return Boolean(config.digioEsignLiveEnabled) && !config.digitapEsignLiveEnabled;
}

/** Prevents concurrent e-sign creates for the same application in this process. */
const esignInFlight = new Set();

class EsignService {
    /**
     * Build the combined loan agreement PDF (same pack Digitap Digi-Sign uses).
     */
    async buildCombinedLoanAgreementPdf(applicationId) {
        const application = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
        if (!application) throw new Error('Application not found');

        const user = await db.select(TABLES.USERS, '*', 'id = ?', [application.user_id]);
        const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [application.user_id]);

        const principal = parseFloat(application.approved_amount || application.principal_amount || 0);
        const tenure = parseInt(application.tenure_days || 14);
        const interestRate = parseFloat(application.applied_interest_rate_daily || (application.interest_rate_per_day > 0.1 ? application.interest_rate_per_day : application.interest_rate_per_day * 100) || 1.0);
        const processingFeePercent = parseFloat(application.processing_fee_percent || 6);

        let parsedFees = {};
        try {
            parsedFees = JSON.parse(application.fee_breakdown || '{}');
        } catch (e) {
            console.error('Failed to parse fee_breakdown', application.fee_breakdown);
        }

        const fallbackLoanDetails = calculateLoanDetails(principal, tenure, interestRate, processingFeePercent);

        let processingFeeAmt = 0;
        let platformFeeAmt = 0;
        let verificationAmt = 0;
        let convenienceAmt = 0;
        let totalFees = 0;
        let gstAmount = 0;
        let totalDeductions = 0;
        let netDisbursement = principal;
        let interestAmount = fallbackLoanDetails.interestAmount;
        let totalPayable = fallbackLoanDetails.totalPayable;

        if (parsedFees._calculated && (parsedFees._calculated.fee_details || parsedFees._calculated.fee_breakdown)) {
            const fees = parsedFees._calculated.fee_details || parsedFees._calculated.fee_breakdown;
            processingFeeAmt = fees.find(f => ['process_fee', 'processing_fee'].includes(f.fee_code))?.fee_amount || 0;
            platformFeeAmt = fees.find(f => f.fee_code === 'platform_fee')?.fee_amount || 0;
            verificationAmt = fees.find(f => ['verification_charges', 'kyc_verification_fee'].includes(f.fee_code))?.fee_amount || 0;
            convenienceAmt = fees.find(f => ['convenience_charges', 'on_boarding_fee'].includes(f.fee_code))?.fee_amount || 0;

            totalFees = parsedFees._calculated.total_fees || 0;
            gstAmount = parsedFees._calculated.gst_on_fees || 0;
            totalDeductions = parsedFees._calculated.total_deductions || 0;
            netDisbursement = parsedFees._calculated.disbursement_amount || netDisbursement;
            interestAmount = parsedFees._calculated.interest_amount || interestAmount;
            totalPayable = parsedFees._calculated.total_repayment || totalPayable;
        } else if (parsedFees.processingFee !== undefined || parsedFees.processing_fee !== undefined || parsedFees.verification_charges !== undefined || parsedFees.kycVerificationFee !== undefined) {
            const getVal = (...keys) => {
                for (const key of keys) {
                    if (parsedFees[key] !== undefined && parsedFees[key] !== null) {
                        return Number(parsedFees[key]);
                    }
                }
                return 0;
            };
            processingFeeAmt = getVal('processingFee', 'processing_fee', 'process_fee');
            platformFeeAmt = getVal('platformFee', 'platform_fee');
            verificationAmt = getVal('kycVerificationFee', 'kyc_verification_fee', 'verificationCharges', 'verification_charges', 'kyc_fee');
            convenienceAmt = getVal('onBoardingFee', 'onboarding_fee', 'convenienceCharges', 'convenience_charges');
            totalFees = getVal('totalFees', 'total_fees', 'totalFeesAmt') || (processingFeeAmt + platformFeeAmt + verificationAmt + convenienceAmt);
            gstAmount = getVal('gst', 'gstAmount', 'gst_on_fees') || (totalFees * 0.18);
            totalDeductions = getVal('totalDeductible', 'total_deductions', 'totalDeductions') || (totalFees + gstAmount);
            netDisbursement = getVal('netDisbursedAmount', 'netDisbursement', 'disbursement_amount') || (principal - totalDeductions);
            interestAmount = getVal('totalInterest', 'interest_amount', 'total_interest') || interestAmount;
            totalPayable = getVal('totalRepayable', 'total_repayment', 'total_payable') || application.total_repayment_amount || totalPayable;
        } else {
            // Single 10% Platform Fee (process_fee); satellites remain 0 for new offers
            const pfPct = processingFeePercent > 0 ? processingFeePercent : 10;
            processingFeeAmt = parseFloat((principal * (pfPct / 100)).toFixed(3));
            platformFeeAmt = 0;
            verificationAmt = 0;
            convenienceAmt = 0;

            totalFees = processingFeeAmt;
            gstAmount = parseFloat((totalFees * 0.18).toFixed(3));
            totalDeductions = parseFloat((totalFees + gstAmount).toFixed(3));
            netDisbursement = parseFloat((principal - totalDeductions).toFixed(3));
        }

        const loanRef = digioReferenceId(application, application.id);
        const templateData = {
            applicantName: profile?.full_name || user?.full_name || 'Customer',
            address: [profile?.current_address || profile?.address, profile?.city, profile?.state, profile?.pincode].filter(Boolean).join(', ') || 'N/A',
            loanAmount: principal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            sanctionDate: moment().format('DD/MM/YYYY'),
            processingFee: processingFeeAmt.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            gstAmount: gstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            verificationCharges: verificationAmt.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            platformFee: platformFeeAmt.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            convenienceCharges: convenienceAmt.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            totalFees: totalFees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            totalDeductible: totalDeductions.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            netDisbursement: netDisbursement.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            dailyInterestRate: interestRate > 0.1 ? interestRate.toFixed(3) : (interestRate * 100).toFixed(3),
            tenureDays: tenure,
            totalRepayment: totalPayable.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            interestAmount: interestAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
            repaymentDate: moment(application.due_date).format('DD/MM/YYYY'),
            applicationNumber: loanRef,
            leadId: application.lead_id || null,
            loanAccountNumber: application.loan_account_number || null,
            websiteUrl: 'https://immediatesalary.com',
            ipAddress: application.ip_address || 'N/A'
        };

        console.log(`[EsignService] Template Data prepared for ${loanRef}:`, {
            principal,
            tenure,
            interestRate,
            processingFeePercent,
            processingFee: processingFeeAmt,
            platformFee: platformFeeAmt,
            verificationFee: verificationAmt,
            convenienceFee: convenienceAmt,
            totalFees,
            gstAmount,
            totalDeductions,
            netDisbursement,
            interestAmount,
            totalPayable
        });

        if (principal > 0 && totalFees === 0) {
            console.warn(`[EsignService] ZERO FEES detected for principal ₹${principal}! Check fee calculation.`);
        }

        const htmlContent = getCombinedLoanTemplate(templateData);
        const pdfBuffer = await pdfService.generatePdfFromHtml(htmlContent);

        if (!pdfBuffer || pdfBuffer.slice(0, 4).toString() !== '%PDF') {
            console.error('PDF Generation failed or returned invalid header');
            throw new Error('Generated file is not a valid PDF document');
        }

        console.log(`PDF Generated Successfully. Size: ${pdfBuffer.length} bytes`);

        return {
            pdfBuffer,
            application,
            user,
            profile,
            loanRef,
            principal,
            tenure,
            interestRate,
            processingFeeAmt,
            platformFeeAmt,
            verificationAmt,
            convenienceAmt,
            totalFees,
            gstAmount,
            totalDeductions,
            netDisbursement,
            totalPayable,
        };
    }

    /**
     * Mark application e-sign complete (Digio/Digitap webhook or staff-uploaded signed PDF).
     */
    async finalizeEsignCompleted({
        applicationId,
        userId,
        signedUrl,
        provider = 'digitap',
        adminId = null,
        reason = 'E-sign completed',
        skipIfAlreadyComplete = true,
        esignRequestId = null,
    }) {
        const applicationBefore = await db.select(
            TABLES.LOAN_APPLICATIONS,
            'application_status, user_id, esign_status, esign_completed_at',
            'id = ?',
            [applicationId]
        );
        if (!applicationBefore) throw new Error('Application not found');

        const resolvedUserId = userId || applicationBefore.user_id;
        const alreadyComplete =
            applicationBefore.application_status === APPLICATION_STATUS.ESIGN_COMPLETED ||
            ['signed', 'completed'].includes(String(applicationBefore.esign_status || '').toLowerCase());

        if (alreadyComplete && skipIfAlreadyComplete) {
            console.log(`[EsignService] Application ${applicationId} already e-sign complete — skipping status side effects`);
            return { success: true, alreadySigned: true };
        }

        await db.update(TABLES.LOAN_APPLICATIONS, {
            application_status: APPLICATION_STATUS.ESIGN_COMPLETED,
            customer_status: APPLICATION_STATUS.ESIGN_COMPLETED,
            esign_status: 'signed',
            internal_status: 'mandate_pending',
            esign_completed_at: getDbTimestamp(),
            updated_at: getDbTimestamp(),
            ...(esignRequestId ? { esign_request_id: esignRequestId } : {}),
        }, 'id = ?', [applicationId]);

        const { clearApplicationStakeholderCaches } = require('../../../middleware/cacheMiddleware');
        const { clearApplicationDetailCache } = require('../../admin/services/applications/applicationCache');
        await clearApplicationStakeholderCaches(applicationId, adminId || []);
        clearApplicationDetailCache(applicationId);

        const statusAuditService = require('../../loan/services/journey/statusAuditService');
        await statusAuditService.logApplicationStatusChange({
            applicationId,
            previousStatus: applicationBefore.application_status || null,
            newStatus: APPLICATION_STATUS.ESIGN_COMPLETED,
            adminId: adminId || null,
            userId: resolvedUserId,
            reason,
            metadata: { workflow_action: 'esign_completed', provider },
        });

        await loanService.updateApplicationStep(
            resolvedUserId,
            'esign',
            STEP_STATUS.COMPLETED,
            applicationId
        );

        const application = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
        const user = await db.select(TABLES.USERS, '*', 'id = ?', [resolvedUserId]);
        const profile = await db.select(TABLES.USER_PROFILES, '*', 'user_id = ?', [resolvedUserId]);

        const completionEmail = [profile?.personal_email, user?.email]
            .map((v) => (v != null ? String(v).trim() : ''))
            .find((v) => v.includes('@')) || null;
        if (completionEmail && signedUrl) {
            await notificationService.sendSignedLoanDocumentsEmail(
                completionEmail,
                profile?.full_name || user?.full_name,
                publicLoanRef(application) || digioReferenceId(application, applicationId),
                signedUrl
            );
        } else if (!completionEmail) {
            console.warn(`[EsignService] Skipping signed-docs email — no email for user ${resolvedUserId}`);
        }

        const mandateEnabled =
            config.easebuzzAutoCollectEnabled === true ||
            config.easebuzzAutoCollectMockMode === true;

        if (mandateEnabled) {
            console.log(`[EsignService] Easebuzz AutoCollect enabled → Initiating eNACH for app ${applicationId}`);
            try {
                const mandateService = require('./mandateService');
                await mandateService.initiateMandateAfterEsign(applicationId, 'NACH');
            } catch (mandateErr) {
                console.error(`[EsignService] Mandate initiation failed (non-blocking):`, mandateErr.message);
            }
        } else {
            console.log(`[EsignService] Mandate disabled. App stays esign_completed until ops queues disbursal sheet.`);
        }

        const socketService = require('../../../utils/infra/socket');
        socketService.broadcast('APPLICATION_UPDATED', {
            applicationId,
            type: 'esign_completed',
            status: APPLICATION_STATUS.ESIGN_COMPLETED,
            message: 'E-Sign completed'
        });
        socketService.broadcast('KYC_WEBHOOK_RECEIVED', {
            time: Date.now(),
            source:
                provider === 'esign_direct'
                    ? 'manual_esign_upload'
                    : provider === 'digio'
                      ? 'digio_esign'
                      : 'digitap_esign',
            applicationId,
        });

        return { success: true, alreadySigned: false };
    }

    /**
     * Check whether e-sign can be started, without calling Digitap/Digio.
     * Returns { ok: false, code, message } for blockers, otherwise
     * { ok: true, application, existingRecord } (with alreadySent details when applicable).
     */
    async assertEsignPreconditions(applicationId, options = {}) {
        const application = await db.select(TABLES.LOAN_APPLICATIONS, '*', 'id = ?', [applicationId]);
        if (!application) {
            return {
                ok: false,
                code: 'APPLICATION_NOT_FOUND',
                message: 'Application not found.',
            };
        }

        const existingRecord = await db.select(
            TABLES.ESIGN_DOCUMENTS,
            '*',
            'loan_application_id = ? AND document_type = ?',
            [applicationId, 'loan_agreement']
        );

        const appEsignStatus = String(application.esign_status || '').toLowerCase();
        const docEsignStatus = String(existingRecord?.esign_status || '').toLowerCase();
        const appStatus = String(application.application_status || '').toLowerCase();
        const loanRef = digioReferenceId(application, application.id);

        const alreadySigned =
            ['signed', 'completed'].includes(appEsignStatus) ||
            ['signed', 'completed', 'success'].includes(docEsignStatus) ||
            appStatus === APPLICATION_STATUS.ESIGN_COMPLETED ||
            appStatus === 'esign_completed';

        if (alreadySigned) {
            return {
                ok: false,
                code: 'ALREADY_SIGNED',
                message: 'Customer has already e-signed this loan agreement.',
                currentStatus: application.application_status,
                applicationNumber: loanRef,
                applicationId: application.id,
            };
        }

        const alreadySent =
            ['sent', 'initiated'].includes(appEsignStatus) ||
            ['sent', 'initiated'].includes(docEsignStatus) ||
            (Boolean(application.esign_request_id) &&
                (appStatus === APPLICATION_STATUS.ESIGN_PENDING || appStatus === 'esign_pending'));

        if (alreadySent) {
            const requestId =
                existingRecord?.esign_request_id || application.esign_request_id || null;
            if (options.regenerate) {
                return {
                    ok: true,
                    alreadySent: false,
                    regenerate: true,
                    previousRequestId: requestId,
                    application,
                    existingRecord,
                    applicationNumber: loanRef,
                    applicationId: application.id,
                };
            }
            const provider = String(existingRecord?.esign_provider || '').toLowerCase();
            const digioSession =
                provider === 'digio'
                    ? digitapEsignService.readStoredDigioEsignSession(existingRecord?.esign_response)
                    : null;
            const storedLink =
                digioSession?.signingLink ||
                digitapEsignService.readStoredSigningLink(existingRecord?.esign_response);
            const signingLink =
                provider === 'digio'
                    ? storedLink || null
                    : digitapEsignService.resolveSigningUrl({
                        eSignUrl: storedLink,
                        docId: requestId,
                    });
            return {
                ok: true,
                alreadySent: true,
                application,
                existingRecord,
                requestId,
                signingLink,
                tokenId: digioSession?.tokenId || null,
                identifier: digioSession?.identifier || null,
                provider: provider || null,
                applicationNumber: loanRef,
                applicationId: application.id,
            };
        }

        // 🔒 Guard: e-sign only after video verification (esign_pending)
        const role = String(options.role || '').toLowerCase();
        const canOverride = role === 'super_admin' || role === 'org_admin' || role === 'admin';
        if (application.application_status !== APPLICATION_STATUS.ESIGN_PENDING) {
            if (!canOverride || !String(options.overrideRemark || '').trim()) {
                return {
                    ok: false,
                    code: 'VIDEO_NOT_VERIFIED',
                    message:
                        'Video verification is still pending. Complete Step 4 (video KYC) before sending the loan agreement for signing.',
                    currentStatus: application.application_status,
                    applicationNumber: loanRef,
                    applicationId: application.id,
                };
            }
        }

        return {
            ok: true,
            alreadySent: false,
            application,
            existingRecord,
            applicationNumber: loanRef,
            applicationId: application.id,
        };
    }

    /**
     * Initiate E-Sign Request for an application
     * Orchestrates: Data Prep -> PDF Gen -> DigiPay Sign Request -> Record Tracking
     */
    async initiateEsign(applicationId, options = {}) {
        const lockKey = String(applicationId);
        if (esignInFlight.has(lockKey)) {
            throw new Error('E-Sign is already being generated for this application. Please wait.');
        }
        esignInFlight.add(lockKey);

        try {
            // 1. Fetch Application & User Data + validate preconditions
            const precheck = await this.assertEsignPreconditions(applicationId, options);
            if (!precheck.ok) {
                const err = new Error(precheck.message);
                err.code = precheck.code;
                throw err;
            }

            const { application, existingRecord } = precheck;

            if (precheck.alreadySent) {
                console.log(
                    `[EsignService] E-sign already sent for app ${precheck.applicationNumber} (request ${precheck.requestId}) — skipping recreate`
                );
                return {
                    success: true,
                    alreadySent: true,
                    requestId: precheck.requestId,
                    signingLink: precheck.signingLink,
                    tokenId: precheck.tokenId || null,
                    identifier: precheck.identifier || null,
                    provider: precheck.provider || null,
                    applicationNumber: precheck.applicationNumber,
                    applicationId: precheck.applicationId,
                };
            }

            const isRegenerate = Boolean(precheck.regenerate);
            const previousRequestId = precheck.previousRequestId || null;
            const previousProvider = String(existingRecord?.esign_provider || '').toLowerCase();
            const digioEsign = useDigioEsign();

            if (isRegenerate && previousRequestId) {
                try {
                    if (previousProvider === 'digio' || (digioEsign && previousProvider !== 'digitap')) {
                        const oldMeta = await digioService.getDocumentDetails(previousRequestId);
                        if (isDigioDocumentSigned(oldMeta)) {
                            console.log(
                                `[EsignService] Customer already signed Digio doc ${previousRequestId} — finalizing instead of regenerating`
                            );
                            await this.handleEsignCompletion(previousRequestId);
                            return {
                                success: true,
                                alreadySigned: true,
                                alreadySent: false,
                                requestId: previousRequestId,
                                applicationNumber: precheck.applicationNumber,
                                applicationId: precheck.applicationId,
                            };
                        }
                    } else {
                        const oldMeta = await digitapEsignService.getEsignDoc(previousRequestId);
                        if (digitapEsignService.isDigitapEsignComplete(oldMeta)) {
                            console.log(
                                `[EsignService] Customer already signed Digitap doc ${previousRequestId} — finalizing instead of regenerating`
                            );
                            await this.handleEsignCompletion(previousRequestId, {
                                downloadUrl: oldMeta.downloadUrl,
                                signers: oldMeta.signers,
                            });
                            return {
                                success: true,
                                alreadySigned: true,
                                alreadySent: false,
                                requestId: previousRequestId,
                                applicationNumber: precheck.applicationNumber,
                                applicationId: precheck.applicationId,
                            };
                        }
                    }
                } catch (lookupErr) {
                    console.warn(
                        `[EsignService] Old doc ${previousRequestId} lookup failed before regenerate (${lookupErr.code || 'n/a'}): ${lookupErr.message}`
                    );
                }
                console.log(
                    `[EsignService] Regenerating ${digioEsign ? 'Digio' : 'Digitap'} e-sign for app ${precheck.applicationNumber} (previous doc ${previousRequestId})`
                );
            }

            const built = await this.buildCombinedLoanAgreementPdf(applicationId);
            const {
                pdfBuffer,
                user,
                profile,
                loanRef,
                principal,
                tenure,
                interestRate,
                processingFeeAmt,
                platformFeeAmt,
                verificationAmt,
                convenienceAmt,
                totalFees,
                gstAmount,
                totalDeductions,
                netDisbursement,
                totalPayable,
            } = built;

            // Prefer email for sanction letter; identifier for Digio/Digitap signer.
            const emailTo = [profile?.personal_email, user?.email]
                .map((v) => (v != null ? String(v).trim() : ''))
                .find((v) => v.includes('@')) || null;
            const mobileTo = [user?.mobile, profile?.mobile]
                .map((v) => (v != null ? String(v).trim() : ''))
                .find((v) => v.length >= 10) || null;
            if (!emailTo && !mobileTo) {
                throw new Error('Borrower email or mobile not found for e-sign initiation');
            }
            if (!emailTo) {
                console.warn(
                    `[EsignService] No email on profile/user for app ${loanRef} — sanction email skipped; staff can share signing link`
                );
            }
            const maskedRecipient = emailTo
                ? `${String(emailTo).slice(0, 2)}***@${String(emailTo).split('@')[1] || '?'}`
                : `mobile:${String(mobileTo).slice(0, 2)}****${String(mobileTo).slice(-2)}`;

            const signerName = String(profile?.full_name || user?.full_name || 'Borrower').slice(0, 75);
            const fileName = `Loan_Agreement_${loanRef}.pdf`;

            let provider = 'digitap';
            let docId = null;
            let signingLink = null;
            let tokenId = null;
            let signerIdentifier = null;
            let generateTraceObj = null;

            if (digioEsign) {
                const mobile10 = mobileTo
                    ? String(mobileTo).replace(/\D/g, '').slice(-10)
                    : '';
                const hasMobile = /^[6-9]\d{9}$/.test(mobile10);
                const identifier = hasMobile ? mobile10 : emailTo;
                signerIdentifier = identifier;
                console.log(
                    `[EsignService] Digio signer identifier resolved to ${
                        hasMobile
                            ? `mobile:${mobile10.slice(0, 2)}****${mobile10.slice(-2)}`
                            : maskedRecipient
                    }`
                );
                const digioSigner = {
                    name: signerName,
                    identifier,
                    sign_type: 'aadhaar',
                };
                if (emailTo) digioSigner.email = emailTo;
                if (hasMobile) digioSigner.phone = mobile10;

                const digioResponse = await digioService.createSignRequest({
                    base64_pdf: pdfBuffer.toString('base64'),
                    file_name: fileName,
                    signers: [digioSigner],
                    expire_in_days: 10,
                    display_on_page: 'all',
                    notify_signers: false,
                    send_sign_link: false,
                    generate_access_token: true,
                    include_authentication_url: true,
                });

                docId = digioResponse?.id || digioResponse?.document_id || null;
                if (!docId) {
                    throw new Error('Digio e-sign did not return a document id');
                }

                tokenId =
                    digioResponse?.tokenId ||
                    digioResponse?.access_token?.id ||
                    (typeof digioResponse?.access_token === 'string'
                        ? digioResponse.access_token
                        : null) ||
                    null;
                if (!tokenId) {
                    const party = Array.isArray(digioResponse?.signing_parties)
                        ? digioResponse.signing_parties[0]
                        : null;
                    tokenId =
                        party?.access_token?.id ||
                        (typeof party?.access_token === 'string' ? party.access_token : null) ||
                        null;
                }

                signingLink =
                    digioResponse?.signingUrl ||
                    digioResponse?.accessUrl ||
                    (typeof resolveDigioGatewayUrl === 'function'
                        ? resolveDigioGatewayUrl(digioResponse, config.digioBaseUrl, {
                              preferredIdentifier: identifier,
                          })
                        : null) ||
                    resolveDigioSigningUrl(digioResponse, config.digioBaseUrl, {
                        preferredIdentifier: identifier,
                    });
                if (!tokenId && !signingLink) {
                    throw new Error(
                        'Failed to resolve Digio e-sign access token or signing URL from createSignRequest response'
                    );
                }

                provider = 'digio';
                console.log(
                    `[EsignService] Digio document ${docId}; SDK token ${tokenId ? 'ready' : 'missing'}; link ${signingLink ? 'ready' : 'n/a'}`
                );
                generateTraceObj = {
                    provider: 'digio',
                    stage: 'create-sign-request',
                    docId,
                    identifier,
                    tokenId: tokenId ? String(tokenId) : null,
                    signingLink,
                    digio_response: {
                        id: digioResponse.id,
                        agreement_status: digioResponse.agreement_status || null,
                        signing_parties: digioResponse.signing_parties || null,
                    },
                    generated_at: new Date().toISOString(),
                    ...(isRegenerate ? { regenerated: true, previous_doc_id: previousRequestId } : {}),
                };
            } else {
                console.log(`[EsignService] Digitap signer identifier resolved to ${maskedRecipient}`);
                const signer = {
                    name: signerName,
                    reason: 'Loan Agreement Acceptance',
                };
                if (mobileTo) signer.mobile = mobileTo;
                if (emailTo) signer.email = emailTo;
                if (profile?.city || profile?.current_city) {
                    signer.location = String(profile.city || profile.current_city).slice(0, 100);
                }

                const uniqueId = `${loanRef}-esign-${Date.now()}`.replace(/[\^&%?#/]/g, '-').slice(0, 100);
                const generated = await digitapEsignService.generateEsign({
                    uniqueId,
                    signers: [signer],
                    reason: 'Loan Agreement Acceptance',
                    templateId: config.digitapEsignTemplateId,
                    fileName,
                });

                if (!generated?.docId || !generated?.uploadUrl) {
                    throw new Error('Digitap Digi-Sign did not return docId/upload URL');
                }

                await digitapEsignService.uploadDocument(generated.uploadUrl, pdfBuffer);

                signingLink = digitapEsignService.resolveSigningUrl({
                    eSignUrl: generated.eSignUrl,
                    docId: generated.docId,
                });
                if (!signingLink) {
                    throw new Error('Failed to resolve Digitap Digi-Sign signing URL');
                }

                docId = generated.docId;
                provider = 'digitap';
                console.log(
                    `[EsignService] Digitap document ${docId}; signing link ready` +
                        (generated.eSignUrl ? ' (Digitap eSignUrl)' : ' (standalone fallback)')
                );
                generateTraceObj = {
                    provider: 'digitap',
                    stage: 'generate-esign',
                    docId,
                    transactionId: generated.transactionId || null,
                    templateId: generated.templateId || config.digitapEsignTemplateId || null,
                    uniqueId: generated.uniqueId || uniqueId,
                    eSignUrl: generated.eSignUrl || null,
                    signingLink,
                    generated_at: new Date().toISOString(),
                    ...(isRegenerate ? { regenerated: true, previous_doc_id: previousRequestId } : {}),
                };
            }

            // 6. Trigger Sanction Letter Email to Customer
            try {
                if (!emailTo) {
                    console.warn(`[EsignService] No email on profile/user — share signing link with ${maskedRecipient}`);
                } else {
                    await notificationService.sendSanctionLetterEmail(
                        emailTo,
                        profile.full_name || user.full_name,
                        loanRef,
                        principal,
                        signingLink,
                        {
                            processingFee: processingFeeAmt,
                            platformFee: platformFeeAmt,
                            verificationCharges: verificationAmt,
                            convenienceCharges: convenienceAmt,
                            totalFees: totalFees,
                            gst: gstAmount,
                            totalDeductible: totalDeductions,
                            netDisbursedAmount: netDisbursement,
                            dailyInterestRate: interestRate > 0.1 ? interestRate : (interestRate * 100), // Handle both 0.36 and 0.0036
                            tenorDays: tenure,
                            totalRepayable: totalPayable,
                            repaymentDate: application.due_date
                        }
                    );
                    console.log(`[EsignService] Sanction letter email triggered for ${loanRef} → ${maskedRecipient}`);
                }
            } catch (emailErr) {
                console.error(`[EsignService] Email trigger failed (non-blocking):`, emailErr.message);
            }

            // 7. Save or Update to tbl_esign_documents
            const existingEsignRow = existingRecord || await db.select(
                TABLES.ESIGN_DOCUMENTS,
                'id',
                'loan_application_id = ? AND document_type = ?',
                [applicationId, 'loan_agreement']
            );

            const generateTrace = JSON.stringify(generateTraceObj);

            const actorPatch = {
                esign_response: generateTrace,
                ...(options.adminId ? { initiated_by_admin_id: options.adminId } : {}),
            };
            const persistActor = async (fn) => {
                try {
                    await fn(actorPatch);
                } catch (err) {
                    const msg = String(err.message || '');
                    if (/initiated_by_admin_id|esign_response|Unknown column/i.test(msg)) {
                        await fn({});
                    } else {
                        throw err;
                    }
                }
            };
            if (existingEsignRow) {
                await persistActor((patch) => db.update(TABLES.ESIGN_DOCUMENTS, {
                    esign_provider: provider,
                    esign_request_id: docId,
                    esign_status: 'sent',
                    ...patch,
                }, 'id = ?', [existingEsignRow.id]));
                console.log(`[EsignService] Updated existing e-sign request for application ${applicationId}`);
            } else {
                await persistActor((patch) => db.insert(TABLES.ESIGN_DOCUMENTS, {
                    user_id: application.user_id,
                    loan_application_id: applicationId,
                    document_type: 'loan_agreement',
                    esign_provider: provider,
                    esign_request_id: docId,
                    esign_status: 'sent',
                    created_at: getDbTimestamp(),
                    ...patch,
                }));
                console.log(`[EsignService] Inserted new e-sign request for application ${applicationId}`);
            }

            if (options.adminId && application.application_status === APPLICATION_STATUS.ESIGN_PENDING) {
                try {
                    const statusAuditService = require('../../loan/services/journey/statusAuditService');
                    await statusAuditService.logApplicationStatusChange({
                        applicationId,
                        previousStatus: application.application_status,
                        newStatus: application.application_status,
                        adminId: options.adminId,
                        reason: isRegenerate
                            ? 'E-sign link regenerated by staff'
                            : (options.overrideRemark || 'E-sign assigned'),
                        metadata: isRegenerate
                            ? {
                                workflow_action: 'esign_regenerated',
                                previous_doc_id: previousRequestId,
                                new_doc_id: docId,
                                provider,
                            }
                            : { workflow_action: 'esign_assigned', provider },
                    });
                } catch (auditErr) {
                    console.error('[EsignService] assign audit failed:', auditErr.message);
                }
            }

            await db.update(TABLES.LOAN_APPLICATIONS, {
                esign_status: 'sent',
                esign_request_id: docId,
            }, 'id = ?', [applicationId]);

            return {
                success: true,
                requestId: docId,
                signingLink,
                tokenId: tokenId ? String(tokenId) : null,
                identifier: signerIdentifier || null,
                applicationNumber: loanRef,
                applicationId: application.id,
                alreadySent: false,
                regenerated: isRegenerate,
                previousRequestId,
                provider,
            };

        } catch (error) {
            console.error('EsignService Error (initiateEsign):', error);
            throw error;
        } finally {
            esignInFlight.delete(lockKey);
        }
    }

    /**
     * Match a Digitap docId to the current e-sign row, or the row whose
     * regenerate trace still points at that doc (previous_doc_id).
     */
    async findEsignRecordByDocId(documentId) {
        const direct = await db.select(
            TABLES.ESIGN_DOCUMENTS,
            '*',
            'esign_request_id = ?',
            [documentId]
        );
        if (direct) return direct;

        const needle = String(documentId || '').trim();
        if (needle.length < 4) return null;
        const safe = needle.replace(/[%_\\]/g, '');
        if (!safe) return null;

        let rows = [];
        try {
            rows = await db.queryAll(
                `SELECT * FROM ${TABLES.ESIGN_DOCUMENTS}
                 WHERE esign_response LIKE ?
                 ORDER BY id DESC
                 LIMIT 8`,
                [`%${safe}%`]
            );
        } catch (err) {
            console.warn(`[EsignService] previous doc lookup failed: ${err.message}`);
            return null;
        }

        for (const row of rows || []) {
            if (digitapEsignService.readPreviousEsignDocId(row.esign_response) === needle) {
                return row;
            }
        }
        return null;
    }

    /**
     * Handle Digio / Digitap e-sign webhook / completion for a document.
     * @param {string} documentId - Digio document id or Digitap docId
     * @param {{ downloadUrl?: string, signers?: object[] }} [options]
     */
    async handleEsignCompletion(documentId, options = {}) {
        console.log(`[EsignService] Starting completion handler for document: ${documentId}`);
        try {
            // 1. Fetch Request Details from DB (current doc, or the doc replaced by regenerate)
            const esignDoc = await this.findEsignRecordByDocId(documentId);
            if (!esignDoc) {
                const missing = new Error(`No esign record found for document ${documentId}`);
                missing.code = 'ESIGN_DOC_NOT_FOUND';
                throw missing;
            }
            console.log(`[EsignService] Found esign record for application: ${esignDoc.loan_application_id}`);

            const alreadyDone = ['signed', 'completed', 'success'].includes(
                String(esignDoc.esign_status || '').toLowerCase()
            );
            if (alreadyDone && esignDoc.signed_document_url) {
                console.log(`[EsignService] Already signed — idempotent skip for ${documentId}`);
                return { success: true, alreadySigned: true };
            }

            const provider = String(esignDoc.esign_provider || '').toLowerCase() || 'digitap';
            let signedPdfBuffer = null;

            if (provider === 'digio') {
                console.log(`[EsignService] Downloading signed PDF from Digio...`);
                signedPdfBuffer = await digioService.downloadSignedDocument(documentId);
            } else {
                let downloadUrl = options.downloadUrl || null;
                if (!downloadUrl) {
                    console.log(`[EsignService] Fetching signed PDF meta via get-esign-doc...`);
                    const meta = await digitapEsignService.getEsignDoc(documentId);
                    downloadUrl = meta.downloadUrl;
                    if (!options.signers?.length && meta.signers?.length) {
                        options.signers = meta.signers;
                    }
                }
                if (!downloadUrl) {
                    throw new Error('No signed document download URL from Digitap');
                }
                console.log(`[EsignService] Downloading signed PDF from Digitap...`);
                const usedWebhookUrl = Boolean(options.downloadUrl);
                try {
                    signedPdfBuffer = await digitapEsignService.downloadSignedPdf(downloadUrl);
                } catch (downloadErr) {
                    if (!usedWebhookUrl) throw downloadErr;
                    console.warn(
                        `[EsignService] Webhook download URL rejected (${downloadErr.status || downloadErr.code}: ${downloadErr.message}) — retrying via get-esign-doc`
                    );
                    const meta = await digitapEsignService.getEsignDoc(documentId);
                    if (!meta.downloadUrl) throw downloadErr;
                    if (!options.signers?.length && meta.signers?.length) {
                        options.signers = meta.signers;
                    }
                    signedPdfBuffer = await digitapEsignService.downloadSignedPdf(meta.downloadUrl);
                }
            }

            if (!signedPdfBuffer || !signedPdfBuffer.length) {
                throw new Error(`Empty signed PDF from ${provider}`);
            }
            console.log(`[EsignService] Downloaded PDF size: ${signedPdfBuffer.length} bytes`);

            // 3. Upload signed PDF to S3
            console.log(`[EsignService] Uploading signed PDF to S3...`);
            const uploadResult = await s3Service.uploadBuffer(signedPdfBuffer, {
                userId: esignDoc.user_id,
                category: 'signed-agreements',
                originalName: `signed_${documentId}.pdf`,
                contentType: 'application/pdf',
                acl: 'private',
            });
            console.log('[EsignService] S3 upload success:', uploadResult.url);

            // 4. Update Esign Record
            console.log(`[EsignService] Updating records in database for application: ${esignDoc.loan_application_id}`);
            await db.update(TABLES.ESIGN_DOCUMENTS, {
                esign_status: 'signed',
                esign_provider: provider,
                esign_request_id: documentId,
                signed_document_url: uploadResult.url,
                signed_at: getDbTimestamp()
            }, 'id = ?', [esignDoc.id]);

            await this.finalizeEsignCompleted({
                applicationId: esignDoc.loan_application_id,
                userId: esignDoc.user_id,
                signedUrl: uploadResult.secure_url || uploadResult.url,
                provider,
                adminId: esignDoc.initiated_by_admin_id || null,
                reason:
                    provider === 'digio'
                        ? 'Customer completed e-sign (Digio webhook)'
                        : 'Customer completed e-sign (Digitap Digi-Sign webhook)',
                esignRequestId: documentId,
            });

            return { success: true };
        } catch (error) {
            console.error('EsignService Error (handleEsignCompletion):', error);
            throw error;
        }
    }
}

module.exports = new EsignService();
