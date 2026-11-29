const db = require('../../config/database');

/**
 * High-performance Pagination & Filtering Utility for Fintech Backend
 * Supports complex joins via baseQuery and secure parameterized filtering.
 */
class QueryLib {
    /**
     * Encode cursor to Base64
     */
    encodeCursor(value) {
        if (value === undefined || value === null) return null;
        return Buffer.from(String(value)).toString('base64');
    }

    /**
     * Decode cursor from Base64
     */
    decodeCursor(encoded) {
        if (!encoded) return null;
        try {
            return Buffer.from(encoded, 'base64').toString('utf8');
        } catch (e) {
            return null;
        }
    }

    /**
     * Execute a paginated query with complex filtering
     * 
     * @param {Object} options 
     * @param {string} options.baseQuery - SQL string including SELECT and FROM/JOIN
     * @param {Object} options.filters - Raw filter values from request (for cursor/page/limit)
     * @param {Array} options.filterConfigs - Array of { field, operator, value, customWhere, params }
     * @param {number} options.page - Current page
     * @param {number} options.limit - Results per page
     * @param {string} options.sortBy - Field to sort by
     * @param {string} options.sortOrder - ASC or DESC
     * @param {Array} options.allowedSortFields - Allow-list for sortBy
     * @param {Object} options.tableAliases - Map of sort fields to qualified table columns (e.g. { 'id': 'la.id' })
     * @param {string} [options.countFrom] - Optional lean "FROM ... JOIN ..." clause used for the
     *   total count instead of wrapping baseQuery. Counting through the full baseQuery forces MySQL
     *   to materialise every display join and select-list subquery for all matching rows — on the
     *   admin loan list that is ~860 ms vs ~11 ms for a count over the driving table alone.
     *   Only include joins whose columns appear in a WHERE predicate; omitting a non-filtering
     *   INNER JOIN is safe only when its FK is NOT NULL (it cannot drop rows).
     */
    async executePaginatedQuery({
        baseQuery,
        countFrom = null,
        filters = {},
        filterConfigs = [],
        groupBy = null,
        page = 1,
        limit = 20,
        sortBy = 'id',
        sortOrder = 'DESC',
        allowedSortFields = ['id'],
        tableAliases = {}
    }) {
        const effectiveLimit = Math.min(parseInt(limit) || 20, 100);
        const effectivePage = Math.max(parseInt(page) || 1, 1);
        const encodedCursor = filters.cursor;
        const cursor = this.decodeCursor(encodedCursor);

        // 1. Build WHERE Clause
        let whereClause = ' WHERE 1=1';
        const queryParams = [];

        for (const config of filterConfigs) {
            if (config.customWhere) {
                whereClause += ` AND ${config.customWhere}`;
                if (config.params) queryParams.push(...config.params);
            } else if (config.value !== undefined && config.value !== null && config.value !== '') {
                if (config.operator === 'IN' && Array.isArray(config.value) && config.value.length > 0) {
                    const placeholders = config.value.map(() => '?').join(',');
                    whereClause += ` AND ${config.field} IN (${placeholders})`;
                    queryParams.push(...config.value);
                } else if (config.operator === 'LIKE') {
                    whereClause += ` AND ${config.field} LIKE ?`;
                    queryParams.push(`%${config.value}%`);
                } else {
                    whereClause += ` AND ${config.field} ${config.operator || '='} ?`;
                    queryParams.push(config.value);
                }
            }
        }

        // 2. Sorting
        const safeSortField = allowedSortFields.includes(sortBy) ? (tableAliases[sortBy] || sortBy) : (tableAliases['id'] || 'id');
        const safeSortOrder = ['ASC', 'DESC'].includes(sortOrder.toUpperCase()) ? sortOrder.toUpperCase() : 'DESC';

        // 3. Grouping
        const groupByClause = groupBy ? ` GROUP BY ${groupBy}` : '';

        // 4. Pagination & Execution
        let paginationClause = '';
        const paginationParams = [];

        if (cursor) {
            const operator = safeSortOrder === 'DESC' ? '<' : '>';
            whereClause += ` AND ${safeSortField} ${operator} ?`;
            queryParams.push(cursor);
            paginationClause = ` ORDER BY ${safeSortField} ${safeSortOrder} LIMIT ?`;
            paginationParams.push(Number(effectiveLimit + 1));
        } else {
            const offset = (effectivePage - 1) * effectiveLimit;
            paginationClause = ` ORDER BY ${safeSortField} ${safeSortOrder} LIMIT ? OFFSET ?`;
            paginationParams.push(Number(effectiveLimit), Number(offset));
        }

        const sql = `${baseQuery} ${whereClause} ${groupByClause} ${paginationClause}`;

        // The count re-runs baseQuery in full (every join, no LIMIT), so it is
        // usually the more expensive of the two. Issue both up front and let the
        // pool overlap them instead of paying data-time + count-time serially.
        const dataPromise = db.queryAll(sql, [...queryParams, ...paginationParams]);
        // A lean countFrom skips the display joins entirely. GROUP BY still needs the
        // wrapper, since the count is then over grouped rows rather than base rows.
        const countSql = countFrom && !groupBy
            ? `SELECT COUNT(*) as total ${countFrom} ${whereClause}`
            : `SELECT COUNT(*) as total FROM (${baseQuery} ${whereClause} ${groupByClause}) as count_table`;
        const countPromise = cursor ? null : db.query(countSql, queryParams);
        // Both are in flight; if the data query throws first, the count must not
        // surface as an unhandled rejection. Re-thrown below via `await`.
        if (countPromise) countPromise.catch(() => {});

        const data = await dataPromise;

        // 5. Cursor Logic
        let nextCursor = null;
        let finalData = data;

        if (cursor) {
            if (data.length > effectiveLimit) {
                finalData = data.slice(0, effectiveLimit);
                const lastItem = finalData[finalData.length - 1];
                nextCursor = this.encodeCursor(lastItem[sortBy] || lastItem.id);
            }
        } else if (data.length === effectiveLimit) {
            const lastItem = data[data.length - 1];
            nextCursor = this.encodeCursor(lastItem[sortBy] || lastItem.id);
        }

        // 6. Total Count (skip for cursor-based pagination — count is unnecessary when nextCursor is the indicator)
        let totalCount = 0;
        if (countPromise) {
            const countResult = await countPromise;
            totalCount = countResult?.total || 0;
        }

        return {
            success: true,
            data: finalData,
            pagination: {
                totalCount,
                limit: effectiveLimit,
                currentPage: cursor ? null : effectivePage,
                nextCursor
            }
        };
    }
}

module.exports = new QueryLib();
