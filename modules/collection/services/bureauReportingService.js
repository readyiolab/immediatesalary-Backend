const db = require('../../../config/database');
const TABLES = require('../../../config/tables');
const moment = require('moment');
const fs = require('fs');
const path = require('path');
const tudfGenerator = require('../../cibil/service/tudfGenerator');
const { publicLoanRef } = require('../../../utils/identity/customerIdentity');

class BureauReportingService {
    /**
     * Generate Bureau Export (CSV)
     * @param {Object} options - { month, year, adminId }
     */
    async generateMonthlyExport({ month, year, adminId }) {
        try {
            // 1. Fetch data for the report
            // We need Active, Overdue, and Closed loans for the period
            const query = `
                SELECT 
                    la.id as application_id,
                    la.lead_id,
                    la.loan_account_number,
                    up.full_name as customer_name,
                    up.mobile,
                    up.pancard as pan,
                    up.dob,
                    up.gender,
                    r.id as repayment_id,
                    r.amount as total_amount,
                    r.principal_component,
                    r.interest_component,
                    r.penalty_component,
                    r.due_date,
                    r.status,
                    r.paid_at,
                    DATEDIFF(IFNULL(r.paid_at, CURDATE()), r.due_date) as dpd
                FROM ${TABLES.REPAYMENTS} r
                JOIN ${TABLES.LOAN_APPLICATIONS} la ON r.loan_application_id = la.id
                JOIN ${TABLES.USER_PROFILES} up ON la.user_id = up.user_id
                WHERE (MONTH(r.due_date) = ? AND YEAR(r.due_date) = ?)
                   OR (r.status != 'paid' AND r.due_date < ?)
            `;

            const firstDayOfMonth = moment(`${year}-${month}-01`, 'YYYY-MM-DD').toDate();
            const records = await db.queryAll(query, [month, year, firstDayOfMonth]);

            if (records.length === 0) {
                return { success: false, message: 'No records found for this period' };
            }

            // Prefer Admin CIBIL reporting cycles for production; this path remains a monthly stub.
            const mappedData = records.map(rec => ({
                consumerName: rec.customer_name,
                dob: rec.dob,
                gender: rec.gender || '02',
                idType: '01',
                idNumber: rec.pan,
                phone: rec.mobile,
                accountNumber: publicLoanRef(rec),
                highCreditAmount: rec.total_amount,
                currentBalance: rec.total_amount,
                dateOpened: rec.due_date,
                dateReported: new Date(),
                occupationCode: '01',
                income: 0,
                dpd: rec.dpd.toString().padStart(3, '0')
            }));

            const memberCode = process.env.CIBIL_MEMBER_ID || 'NB09690001';
            const shortName = process.env.CIBIL_SHORT_NAME || 'HMTFINPL';
            const fileContent = tudfGenerator.generateTudfFile(mappedData, {
                memberCode,
                shortName,
            });

            // 3. Save file
            const fileName = tudfGenerator.generateFileName(memberCode);
            const uploadDir = path.join(__dirname, '../../../public/exports/bureau');
            
            if (!fs.existsSync(uploadDir)) {
                fs.mkdirSync(uploadDir, { recursive: true });
            }

            const filePath = path.join(uploadDir, fileName);
            fs.writeFileSync(filePath, fileContent);

            // 4. Log in database
            const exportRecord = {
                export_type: 'cibil_tudf',
                file_path: `/exports/bureau/${fileName}`,
                record_count: records.length,
                period_month: month,
                period_year: year,
                created_by: adminId,
                status: 'completed'
            };

            const result = await db.insert(TABLES.BUREAU_EXPORTS, exportRecord);

            return {
                success: true,
                message: 'CIBIL TUDF Export generated successfully',
                data: {
                    id: result.insertId,
                    filePath: exportRecord.file_path,
                    recordCount: records.length,
                    format: 'TUDF'
                }
            };

        } catch (error) {
            console.error('Bureau Export Error:', error);
            throw error;
        }
    }

    /**
     * Get Export History
     */
    async getExportHistory() {
        return await db.selectAll(TABLES.BUREAU_EXPORTS, '*', '', [], 'ORDER BY created_at DESC');
    }
}

module.exports = new BureauReportingService();
