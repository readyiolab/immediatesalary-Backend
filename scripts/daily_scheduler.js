/**
 * Daily Scheduler Script
 * Runs daily tasks: payment reminders, penalties, incomplete-application nudges
 * 
 * Can be run via:
 * 1. PM2 cron: Add to ecosystem.config.js
 * 2. System cron: 0 9 * * * node /path/to/scripts/daily_scheduler.js
 * 3. Manually: node scripts/daily_scheduler.js
 * 
 * Recommended run time: 9:00 AM daily
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const moment = require('moment');

// Services
const reminderService = require('../modules/collection/services/reminderService');
const collectionService = require('../modules/collection/services/collectionService');
const incompleteApplicationReminderService = require('../modules/loan/services/application/incompleteApplicationReminderService');
const { processScheduledNocs } = require('../modules/loan/services/closure/nocScheduleService');

async function runDailyTasks() {
    const startTime = Date.now();
    console.log('═'.repeat(60));
    console.log(`📅 DAILY SCHEDULER - ${moment().format('YYYY-MM-DD HH:mm:ss')}`);
    console.log('═'.repeat(60));

    const results = {
        reminders: null,
        penalties: null,
        incompleteApps: null,
        nocIssuance: null,
        errors: []
    };

    try {
        // ========================================
        // 1. SEND PAYMENT REMINDERS
        // ========================================
        console.log('\n📧 Running Payment Reminders...');
        console.log('─'.repeat(40));

        try {
            results.reminders = await reminderService.runAllReminders();

            console.log('\n📊 Reminder Summary:');
            if (results.reminders.results) {
                for (const r of results.reminders.results) {
                    console.log(`   ${r.type}: ${r.sent} sent, ${r.failed} failed, ${r.skipped} skipped`);
                }
            }
            console.log(`   ✅ Total Sent: ${results.reminders.summary.totalSent}`);
        } catch (err) {
            console.error('   ❌ Reminder Error:', err.message);
            results.errors.push({ task: 'reminders', error: err.message });
        }

        // ========================================
        // 2. APPLY DAILY PENALTIES
        // ========================================
        console.log('\n💰 Applying Daily Penalties...');
        console.log('─'.repeat(40));

        try {
            results.penalties = await collectionService.applyDailyPenalties();

            console.log(`   ✅ Applied: ${results.penalties.applied}`);
            console.log(`   ❌ Failed: ${results.penalties.failed}`);
            console.log(`   📈 Rate: ${results.penalties.penaltyRate}`);
        } catch (err) {
            console.error('   ❌ Penalty Error:', err.message);
            results.errors.push({ task: 'penalties', error: err.message });
        }

        // ========================================
        // 3. INCOMPLETE APPLICATION NUDGES
        // ========================================
        console.log('\n📝 Incomplete Application Reminders...');
        console.log('─'.repeat(40));

        try {
            results.incompleteApps = await incompleteApplicationReminderService.sendReminders();

            console.log(`   ✅ Sent: ${results.incompleteApps.sent}`);
            console.log(`   ❌ Failed: ${results.incompleteApps.failed}`);
            console.log(`   ⏭ Skipped: ${results.incompleteApps.skipped}`);
            console.log(`   📦 Processed: ${results.incompleteApps.processed}`);
        } catch (err) {
            console.error('   ❌ Incomplete app reminder error:', err.message);
            results.errors.push({ task: 'incomplete_apps', error: err.message });
        }

        // ========================================
        // 4. SCHEDULED NOC ISSUANCE (3-day delay after closure)
        // ========================================
        console.log('\n📄 Processing Scheduled NOC Issuance...');
        console.log('─'.repeat(40));

        try {
            results.nocIssuance = await processScheduledNocs();
            console.log(`   ✅ Issued: ${results.nocIssuance.issued}`);
            console.log(`   ❌ Failed: ${results.nocIssuance.failed}`);
            console.log(`   📦 Processed: ${results.nocIssuance.processed}`);
        } catch (err) {
            console.error('   ❌ NOC issuance error:', err.message);
            results.errors.push({ task: 'noc_issuance', error: err.message });
        }

        // ========================================
        // SUMMARY
        // ========================================
        const duration = ((Date.now() - startTime) / 1000).toFixed(2);

        console.log('\n' + '═'.repeat(60));
        console.log('📋 DAILY SCHEDULER COMPLETE');
        console.log('═'.repeat(60));
        console.log(`   Duration: ${duration}s`);
        console.log(`   Status: ${results.errors.length === 0 ? '✅ SUCCESS' : '⚠️ PARTIAL'}`);

        if (results.errors.length > 0) {
            console.log(`   Errors: ${results.errors.length}`);
            results.errors.forEach(e => console.log(`      - ${e.task}: ${e.error}`));
        }

        console.log('═'.repeat(60) + '\n');

        return results;

    } catch (err) {
        console.error('\n❌ CRITICAL ERROR:', err);
        process.exit(1);
    }
}

// ========================================
// MAIN EXECUTION
// ========================================

// Check if running directly (not imported)
if (require.main === module) {
    runDailyTasks()
        .then(() => {
            console.log('Daily scheduler completed successfully.');
            process.exit(0);
        })
        .catch(err => {
            console.error('Daily scheduler failed:', err);
            process.exit(1);
        });
} else {
    // Export for use as module
    module.exports = { runDailyTasks };
}
