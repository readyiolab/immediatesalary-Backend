const db = require('../../config/database');
const queryLib = require('../../utils/infra/queryLib');
const { CASH_IN_ENTRY_TYPES_SQL } = require('../../config/constants');

/**
 * Ledger Service
 * Handles double-entry postings to ensure financial integrity.
 */
class LedgerService {
    /**
     * Post a balanced double-entry transaction
     */
    async postBalancedEntry({ transactionId, loanId, userId, entryType, postings, adminId, connection = null }) {
        // 1. Validation: Sum of debits must equal sum of credits
        const totalDebit = postings.reduce((sum, p) => sum + (parseFloat(p.debit) || 0), 0);
        const totalCredit = postings.reduce((sum, p) => sum + (parseFloat(p.credit) || 0), 0);

        if (Math.abs(totalDebit - totalCredit) > 0.01) {
            throw new Error(`Ledger Imbalance Detected: Debits (${totalDebit}) != Credits (${totalCredit}) for TX ${transactionId}`);
        }

        const ownsTransaction = !connection;
        const transactionConnection = connection || await db.beginTransaction();
        try {
            for (const posting of postings) {
                await transactionConnection.execute(
                    `INSERT INTO tbl_ledger_entries 
                    (transaction_id, loan_application_id, user_id, account_type, account_name, debit, credit, entry_type, description, admin_id) 
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        transactionId || null,
                        loanId || null,
                        userId || null,
                        posting.accountType || 'OTHER',
                        posting.accountName || 'UNKNOWN',
                        posting.debit || 0,
                        posting.credit || 0,
                        entryType || 'ADMIN_ADJUSTMENT',
                        posting.description || '',
                        adminId || null
                    ]
                );
            }

            if (ownsTransaction) await db.commit(transactionConnection);
            console.log(`[Ledger] Successfully posted balanced entry for TX: ${transactionId}`);
            return { status: true, transactionId };
        } catch (err) {
            if (ownsTransaction) await db.rollback(transactionConnection);
            console.error(`[Ledger] Posting Failed for TX ${transactionId}:`, err);
            throw err;
        }
    }

    /**
     * Get Ledger balance for a specific loan
     */
    async getLoanBalance(loanId) {
        const result = await db.query(
            `SELECT 
                SUM(debit) as total_debit, 
                SUM(credit) as total_credit,
                (SUM(debit) - SUM(credit)) as net_balance
            FROM tbl_ledger_entries 
            WHERE loan_application_id = ?`,
            [loanId]
        );
        return result || { total_debit: 0, total_credit: 0, net_balance: 0 };
    }

    /**
     * Get Paginated Ledger Entries with Filters
     * Supports: search, date range, entryType, accountName, amountMin, amountMax, userId, loanId
     */
    async getLedgerEntries(filters) {
        const { page = 1, limit = 50, startDate, endDate, entryType, accountName, search, userId, loanId, amountMin, amountMax, sortBy = 'created_at', sortOrder = 'DESC' } = filters;

        const baseQuery = `
            SELECT l.*, u.mobile, up.full_name, la.lead_id, la.loan_account_number 
            FROM tbl_ledger_entries l
            LEFT JOIN tbl_users u ON l.user_id = u.id
            LEFT JOIN tbl_user_profiles up ON u.id = up.user_id
            LEFT JOIN tbl_loan_applications la ON l.loan_application_id = la.id
        `;

        const filterConfigs = [];

        // FIX: Append time to dates so entries from the full day are included
        if (startDate) filterConfigs.push({ field: 'l.created_at', operator: '>=', value: `${startDate} 00:00:00` });
        if (endDate) filterConfigs.push({ field: 'l.created_at', operator: '<=', value: `${endDate} 23:59:59` });
        if (entryType) filterConfigs.push({ field: 'l.entry_type', operator: '=', value: entryType });
        if (accountName) filterConfigs.push({ field: 'l.account_name', operator: '=', value: accountName });
        if (userId) filterConfigs.push({ field: 'l.user_id', operator: '=', value: userId });
        if (loanId) filterConfigs.push({ field: 'l.loan_application_id', operator: '=', value: loanId });

        // NEW: Amount range filters
        if (amountMin) {
            filterConfigs.push({
                field: 'amount_min',
                customWhere: '(l.debit >= ? OR l.credit >= ?)',
                params: [parseFloat(amountMin), parseFloat(amountMin)]
            });
        }
        if (amountMax) {
            filterConfigs.push({
                field: 'amount_max',
                customWhere: '(l.debit <= ? AND l.credit <= ?)',
                params: [parseFloat(amountMax), parseFloat(amountMax)]
            });
        }

        if (search) {
            filterConfigs.push({
                field: 'search',
                customWhere: '(la.lead_id LIKE ? OR la.loan_account_number LIKE ? OR up.full_name LIKE ? OR u.mobile LIKE ? OR l.transaction_id LIKE ? OR l.description LIKE ?)',
                params: [`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`]
            });
        }

        const { data: entries, pagination } = await queryLib.executePaginatedQuery({
            baseQuery,
            filters,
            filterConfigs,
            page,
            limit,
            sortBy,
            sortOrder,
            allowedSortFields: ['id', 'created_at', 'debit', 'credit', 'entry_type'],
            tableAliases: {
                'id': 'l.id',
                'created_at': 'l.created_at',
                'debit': 'l.debit',
                'credit': 'l.credit',
                'entry_type': 'l.entry_type'
            }
        });

        return { entries, pagination };
    }

    /**
     * Get Financial Summary for Dashboard
     */
    async getFinancialSummary(startDate = null, endDate = null) {
        let filter = '';
        const params = [];
        // FIX: Append time to date filters
        if (startDate) { filter += ' AND created_at >= ?'; params.push(`${startDate} 00:00:00`); }
        if (endDate) { filter += ' AND created_at <= ?'; params.push(`${endDate} 23:59:59`); }

        const summary = await db.query(
            `SELECT 
                COALESCE(SUM(CASE WHEN entry_type = 'DISBURSEMENT' AND account_name = 'Cash_At_Bank' THEN credit ELSE 0 END), 0) as total_disbursed,
                COALESCE(SUM(CASE WHEN entry_type IN (${CASH_IN_ENTRY_TYPES_SQL}) AND account_name = 'Cash_At_Bank' THEN debit ELSE 0 END), 0) as total_collected,
                COALESCE(SUM(CASE WHEN account_name = 'Loan_Receivable' THEN debit - credit ELSE 0 END), 0) as outstanding_principal,
                COALESCE(SUM(CASE WHEN account_name = 'Interest_Income' THEN debit ELSE 0 END), 0) as interest_accrued,
                COALESCE(SUM(CASE WHEN account_name = 'Penal_Interest_Income' THEN debit ELSE 0 END), 0) as penalties_accrued
            FROM tbl_ledger_entries 
            WHERE 1=1 ${filter}`,
            params
        );

        const result = summary || {
            total_disbursed: 0,
            total_collected: 0,
            outstanding_principal: 0,
            interest_accrued: 0,
            penalties_accrued: 0
        };

        // Add non-technical summary for stakeholders
        result.non_tech_summary = {
            total_disbursed: "Total money lent to customers. This represents the 'outflow' from the company bank account.",
            total_collected: "Total money repaid by customers. This includes principal, interest, and any penalties.",
            outstanding_principal: "The amount of lent money that is still with customers and yet to be repaid.",
            interest_accrued: "Total profit earned from interest on active and closed loans.",
            penalties_accrued: "Total charges applied for late payments or defaults."
        };

        return result;
    }

    /**
     * Get Account-level breakdown
     */
    async getAccountBreakdown(startDate = null, endDate = null) {
        let filter = '';
        const params = [];
        // FIX: Append time to date filters
        if (startDate) { filter += ' AND created_at >= ?'; params.push(`${startDate} 00:00:00`); }
        if (endDate) { filter += ' AND created_at <= ?'; params.push(`${endDate} 23:59:59`); }

        return await db.queryAll(
            `SELECT 
                account_name, 
                account_type, 
                SUM(debit) as total_debit, 
                SUM(credit) as total_credit,
                SUM(debit - credit) as balance
            FROM tbl_ledger_entries 
            WHERE 1=1 ${filter}
            GROUP BY account_name, account_type`,
            params
        );
    }

    /**
     * Soft-void every posting on a transaction so Cash_At_Bank drops out of
     * MIS cash-in queries (CASH_IN entry types only). Keeps the rows for audit.
     */
    async voidTransaction(transactionId, { reason, adminId, connection = null } = {}) {
        const tx = String(transactionId || '').trim();
        if (!tx) throw new Error('transactionId is required to void a ledger transaction');

        const note = String(reason || 'Voided').trim();

        const rows = connection
            ? (await connection.execute(
                `SELECT id, entry_type, description
                 FROM tbl_ledger_entries
                 WHERE transaction_id = ?`,
                [tx]
              ))[0]
            : await db.queryAll(
                `SELECT id, entry_type, description
                 FROM tbl_ledger_entries
                 WHERE transaction_id = ?`,
                [tx]
              );

        if (!rows || !rows.length) {
            return { status: true, transactionId: tx, voided: 0 };
        }

        let voided = 0;
        for (const row of rows) {
            const entryType = String(row.entry_type || '');
            if (entryType.startsWith('VOIDED')) continue;
            const description = [row.description, `VOIDED: ${note}`]
                .map((s) => (s == null ? '' : String(s).trim()))
                .filter(Boolean)
                .join('; ');
            if (connection) {
                await connection.execute(
                    `UPDATE tbl_ledger_entries
                     SET entry_type = ?, description = ?, admin_id = COALESCE(?, admin_id)
                     WHERE id = ?`,
                    [`VOIDED_${entryType || 'ENTRY'}`, description, adminId || null, row.id]
                );
            } else {
                await db.query(
                    `UPDATE tbl_ledger_entries
                     SET entry_type = ?, description = ?, admin_id = COALESCE(?, admin_id)
                     WHERE id = ?`,
                    [`VOIDED_${entryType || 'ENTRY'}`, description, adminId || null, row.id]
                );
            }
            voided += 1;
        }

        return { status: true, transactionId: tx, voided };
    }

    /**
     * Export Ledger entries as flat array (for CSV)
     */
    async getExportData(filters) {
        const { startDate, endDate, entryType, accountName, search } = filters;
        
        let where = '1=1';
        const params = [];
        
        if (startDate) { where += ' AND l.created_at >= ?'; params.push(`${startDate} 00:00:00`); }
        if (endDate) { where += ' AND l.created_at <= ?'; params.push(`${endDate} 23:59:59`); }
        if (entryType) { where += ' AND l.entry_type = ?'; params.push(entryType); }
        if (accountName) { where += ' AND l.account_name = ?'; params.push(accountName); }
        if (search) {
            where += ' AND (la.lead_id LIKE ? OR la.loan_account_number LIKE ? OR up.full_name LIKE ? OR l.transaction_id LIKE ?)';
            params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
        }

        return await db.queryAll(`
            SELECT 
                l.created_at as date,
                l.transaction_id,
                up.full_name as customer_name,
                u.mobile as customer_mobile,
                la.lead_id,
                la.loan_account_number,
                l.entry_type,
                l.account_name,
                l.account_type,
                l.debit,
                l.credit,
                l.description
            FROM tbl_ledger_entries l
            LEFT JOIN tbl_users u ON l.user_id = u.id
            LEFT JOIN tbl_user_profiles up ON u.id = up.user_id
            LEFT JOIN tbl_loan_applications la ON l.loan_application_id = la.id
            WHERE ${where}
            ORDER BY l.created_at DESC
            LIMIT 5000
        `, params);
    }
}

module.exports = new LedgerService();
