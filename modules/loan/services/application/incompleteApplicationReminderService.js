/**
 * Incomplete application reminder — nudge customers who left mid-apply.
 * Runs from daily_scheduler (once per day per eligible draft app).
 */
const db = require('../../../../config/database');
const TABLES = require('../../../../config/tables');
const notificationService = require('../../../../services/notification/notificationService');
const helpers = require('../../../../utils/common/helpers');
const { publicLoanRef } = require('../../../../utils/identity/customerIdentity');

const INCOMPLETE_STATUSES = ['draft', 'pending_eligibility'];
const MAX_AGE_DAYS = 21;
const IDLE_HOURS = 6;
const BATCH_SIZE = 100;

class IncompleteApplicationReminderService {
  /**
   * Find draft/pending_eligibility apps idle ≥6h, created within 21 days,
   * not already reminded today, with a usable email.
   */
  async fetchEligibleBatch(limit = BATCH_SIZE) {
    return db.queryAll(
      `SELECT
         la.id,
         la.lead_id,
         la.loan_account_number,
         la.user_id,
         la.application_status,
         la.last_incomplete_reminder_at,
         COALESCE(NULLIF(TRIM(u.email), ''), NULLIF(TRIM(up.personal_email), '')) AS recipient_email,
         COALESCE(NULLIF(TRIM(up.full_name), ''), 'Customer') AS recipient_name
       FROM ${TABLES.LOAN_APPLICATIONS} la
       INNER JOIN ${TABLES.USERS} u ON u.id = la.user_id
       LEFT JOIN ${TABLES.USER_PROFILES} up ON up.user_id = la.user_id
       WHERE la.application_status IN (?, ?)
         AND la.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
         AND la.updated_at < DATE_SUB(NOW(), INTERVAL ? HOUR)
         AND (
           la.last_incomplete_reminder_at IS NULL
           OR DATE(la.last_incomplete_reminder_at) < CURDATE()
         )
         AND (
           (u.email IS NOT NULL AND TRIM(u.email) <> '')
           OR (up.personal_email IS NOT NULL AND TRIM(up.personal_email) <> '')
         )
       ORDER BY la.updated_at ASC
       LIMIT ?`,
      [...INCOMPLETE_STATUSES, MAX_AGE_DAYS, IDLE_HOURS, limit]
    );
  }

  async sendReminders() {
    const summary = { sent: 0, failed: 0, skipped: 0, processed: 0 };
    let batch;

    do {
      batch = await this.fetchEligibleBatch(BATCH_SIZE);
      if (!batch.length) break;

      for (const app of batch) {
        summary.processed += 1;
        const email = app.recipient_email;
        if (!email) {
          summary.skipped += 1;
          continue;
        }

        try {
          const result = await notificationService.sendIncompleteApplicationReminderEmail(
            email,
            app.recipient_name,
            publicLoanRef(app)
          );

          if (result && result.success === false) {
            summary.failed += 1;
            continue;
          }

          await db.update(
            TABLES.LOAN_APPLICATIONS,
            { last_incomplete_reminder_at: helpers.getDbTimestamp() },
            'id = ?',
            [app.id]
          );
          summary.sent += 1;
        } catch (err) {
          console.error(
            `[incomplete-reminder] Failed for app ${app.id}:`,
            err.message
          );
          summary.failed += 1;
          // Stamp anyway on hard failure? Prefer not — allow retry next day.
        }
      }
    } while (batch.length === BATCH_SIZE);

    return summary;
  }
}

module.exports = new IncompleteApplicationReminderService();
