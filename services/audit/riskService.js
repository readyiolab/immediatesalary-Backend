const db = require('../../config/database');
const moment = require('moment');
const { v4: uuidv4 } = require('uuid');

const TABLES = require('../../config/tables');
const { bankFingerprint, normalizeAccountNumber, normalizeIfsc } = require('../../utils/fraud/bankFingerprint');

const VELOCITY_LIMITS = {
    SIGNUP: { count: 5, windowHours: 24, identifierType: 'ip' },
    LOGIN: { count: 10, windowHours: 1, identifierType: 'ip' },
    LOAN_APPLICATION: { count: 3, windowHours: 720, identifierType: 'user_id' } // 30 days
};

const OPEN_LOAN_STATUSES = [
    'draft', 'submitted', 'under_review', 'credit_review', 'underwriter_review',
    'approved', 'offer_sent', 'offer_accepted', 'video_pending', 'esign_pending',
    'esign_completed', 'mandate_pending', 'payment_pending', 'disbursed',
];

class RiskService {
    /**
     * Check if an action is allowed based on velocity limits
     */
    async checkVelocity(type, identifier, userId = null) {
        // Bypass velocity limits in development mode for easier testing
        if (process.env.NODE_ENV === 'development') {
            return { allowed: true };
        }

        const config = VELOCITY_LIMITS[type.toUpperCase()];

        if (!config) return { allowed: true };

        const startTime = moment().subtract(config.windowHours, 'hours').format('YYYY-MM-DD HH:mm:ss');

        let query, params;
        if (type.toUpperCase() === 'LOAN_APPLICATION') {
            query = `SELECT COUNT(*) as count FROM ${TABLES.LOAN_APPLICATIONS} WHERE user_id = ? AND created_at > ?`;
            params = [userId, startTime];
        } else {
            const activityType = type.toLowerCase() === 'signup' ? 'register' : 'login';
            query = `SELECT COUNT(*) as count FROM ${TABLES.USER_ACTIVITY} WHERE activity_type = ? AND ip_address = ? AND created_at > ?`;
            params = [activityType, identifier, startTime];
        }

        const result = await db.queryAll(query, params);
        const count = result[0]?.count || 0;

        if (count >= config.count) {
            await this.recordRiskEvent({
                riskType: `velocity_${type.toLowerCase()}`,
                severity: 'medium',
                userId,
                identifierType: config.identifierType,
                identifierValue: identifier,
                details: { count, limit: config.count, windowHours: config.windowHours },
                isBlocked: true
            });
            return { allowed: false, reason: `Velocity limit exceeded for ${type}. Please try again later.` };
        }

        return { allowed: true };
    }

    /**
     * Check for cross-account linkages (PAN, Bank fingerprint, Device).
     * Returns risks with `hard` when peer has open/disbursed loan (PAN/bank).
     */
    async checkLinkage(userId, data) {
        const { pancard, bankAccount, bankIfsc, bankFingerprint: fpIn, deviceId } = data;
        const risks = [];

        // 1. PAN Linkage
        if (pancard) {
            const panNorm = String(pancard).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            const existingPans = await db.queryAll(
                `SELECT user_id FROM ${TABLES.USER_PROFILES}
                 WHERE UPPER(REPLACE(pancard, ' ', '')) = ? AND user_id != ?
                 LIMIT 20`,
                [panNorm, userId]
            );
            for (const existingPan of existingPans || []) {
                const hard = await this._peerHasOpenLoan(existingPan.user_id);
                risks.push({
                    type: 'linkage_pan',
                    relatedId: existingPan.user_id,
                    value: panNorm,
                    hard,
                });
            }
        }

        // 2. Bank Account Linkage via fingerprint (DISBURSAL_BANK_DETAILS — not BANK_DETAILS)
        const fp =
            fpIn ||
            bankFingerprint({
                account_number: bankAccount,
                ifsc_code: bankIfsc,
            });

        if (fp || bankAccount) {
            let peers = [];
            if (fp) {
                peers = await db.queryAll(
                    `SELECT user_id FROM ${TABLES.DISBURSAL_BANK_DETAILS}
                     WHERE account_fingerprint = ? AND user_id != ?
                     LIMIT 20`,
                    [fp, userId]
                ).catch(() => []);
            }
            if ((!peers || !peers.length) && bankAccount) {
                const acct = normalizeAccountNumber(bankAccount);
                const ifsc = normalizeIfsc(bankIfsc);
                if (ifsc) {
                    peers = await db.queryAll(
                        `SELECT user_id FROM ${TABLES.DISBURSAL_BANK_DETAILS}
                         WHERE account_number = ? AND UPPER(ifsc_code) = ? AND user_id != ?
                         LIMIT 20`,
                        [acct, ifsc, userId]
                    ).catch(() => []);
                } else {
                    peers = await db.queryAll(
                        `SELECT user_id FROM ${TABLES.DISBURSAL_BANK_DETAILS}
                         WHERE account_number = ? AND user_id != ?
                         LIMIT 20`,
                        [acct, userId]
                    ).catch(() => []);
                }
            }
            for (const existingBank of peers || []) {
                const hard = await this._peerHasOpenLoan(existingBank.user_id);
                risks.push({
                    type: 'linkage_bank',
                    relatedId: existingBank.user_id,
                    value: fp || normalizeAccountNumber(bankAccount),
                    hard,
                });
            }
        }

        // 3. Device ID Linkage
        if (deviceId) {
            const deviceUsers = await db.queryAll(
                `SELECT DISTINCT user_id FROM ${TABLES.LOAN_APPLICATIONS} WHERE device_id = ? AND user_id != ?`,
                [deviceId, userId]
            );
            if (deviceUsers.length >= 2) {
                risks.push({ type: 'linkage_device', details: { otherUsers: deviceUsers.map(u => u.user_id) }, value: deviceId, hard: false });
            }
        }

        for (const risk of risks) {
            await this.recordRiskEvent({
                riskType: risk.type,
                severity: risk.hard || risk.type === 'linkage_pan' ? 'high' : 'medium',
                userId,
                relatedId: risk.relatedId,
                identifierType: risk.type.split('_')[1],
                identifierValue: risk.value,
                details: { ...(risk.details || {}), hard: Boolean(risk.hard) },
                isBlocked: Boolean(risk.hard && (risk.type === 'linkage_pan' || risk.type === 'linkage_bank')),
            });
        }

        return risks;
    }

    async _peerHasOpenLoan(peerUserId) {
        if (!peerUserId) return false;
        const placeholders = OPEN_LOAN_STATUSES.map(() => '?').join(',');
        const row = await db.select(
            TABLES.LOAN_APPLICATIONS,
            'id',
            `user_id = ? AND application_status IN (${placeholders}) LIMIT 1`,
            [peerUserId, ...OPEN_LOAN_STATUSES]
        );
        return Boolean(row);
    }

    /**
     * Check if an identifier is manually or automatically blocked
     */
    async isBlocked(identifier, type) {
        const block = await db.select(
            TABLES.BLOCKED_IDENTIFIERS,
            '*',
            'identifier_type = ? AND identifier_value = ? AND is_active = 1 AND (expires_at IS NULL OR expires_at > NOW())',
            [type, identifier]
        );
        return block ? { blocked: true, reason: block.reason } : { blocked: false };
    }

    /**
     * Record a risk event in the forensic audit trail
     */
    async recordRiskEvent(eventData) {
        try {
            await db.insert(TABLES.RISK_EVENTS, {
                uuid: uuidv4(),
                risk_type: eventData.riskType,
                severity: eventData.severity,
                user_id: eventData.userId,
                related_id: eventData.relatedId || null,
                identifier_type: eventData.identifierType,
                identifier_value: eventData.identifierValue,
                details: JSON.stringify(eventData.details || {}),
                is_blocked: eventData.isBlocked ? 1 : 0
            });
        } catch (err) {
            console.error('[RiskService] Failed to record risk event:', err.message);
        }
    }
}

module.exports = new RiskService();
