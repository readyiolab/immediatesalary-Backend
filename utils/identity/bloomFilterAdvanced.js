const redisClient = require('../infra/redisClient');
const db = require('../../config/database');
const TABLES = require('../../config/tables');

/**
 * Advanced Enterprise Bloom Filter Integration Layer.
 * Protects against Cache Penetration by quickly discarding queries for keys/IDs 
 * that definitely do not exist, saving database and Redis query cycles.
 * 
 * Supports native RedisBloom commands (BF.RESERVE, BF.ADD, BF.EXISTS, BF.MADD) via ioredis
 * with fully automated, robust fallbacks to standard Redis Sets if the target environment lacks the module.
 */
class BloomFilterAdvanced {
    constructor() {
        // Cached indicator of native module availability. Evaluated lazy-loaded on demand.
        this.useRedisBloom = null;
        
        // Canonical namespaces for pre-warmed entities
        this.keys = {
            USERS: 'bf:adv:users',
            LOANS: 'bf:adv:loans',
            APPLICATIONS: 'bf:adv:apps',
            ADMINS: 'bf:adv:admins',
            BLACKLIST_PAN: 'bf:adv:blacklist:pan',
            BLACKLIST_MOBILE: 'bf:adv:blacklist:mobile',
            MOBILE: 'bf:adv:mobile',
            EMAIL: 'bf:adv:email',
            PAN: 'bf:adv:pan'
        };
        // Backwards compatibility alias for uppercase KEYS
        this.KEYS = this.keys;
    }

    /**
     * Internal verification checking if native RedisBloom module commands are loadable.
     * @returns {Promise<boolean>} True if module supported, False otherwise
     */
    async _checkModuleSupport() {
        if (this.useRedisBloom !== null) return this.useRedisBloom;
        try {
            // Non-destructive check: probe existence of a test key
            await redisClient.call('BF.EXISTS', 'bf:probe:capability', 'probe');
            this.useRedisBloom = true;
            console.log('✨ [BloomFilter] Native RedisBloom module detected and enabled!');
        } catch (err) {
            const msg = (err.message || '').toLowerCase();
            if (msg.includes('unknown command') || msg.includes('not available')) {
                this.useRedisBloom = false;
                console.log('⚠️ [BloomFilter] RedisBloom module absent or restricted. Activating resilient Redis Set fallback engine.');
            } else {
                // If it succeeded or returned 0/false natively without throwing unknown command, it exists
                this.useRedisBloom = true;
            }
        }
        return this.useRedisBloom;
    }

    /**
     * Reserve/Initialize a customized Bloom filter allocation.
     * @param {string} key - Canonical Filter Key
     * @param {number} errorRate - Desired false positive probability ratio (default 0.01)
     * @param {number} capacity - Projected max cardinality of target dataset (default 100000)
     * @returns {Promise<boolean>} Success indicator
     */
    async reserve(key, errorRate = 0.01, capacity = 100000) {
        const isNative = await this._checkModuleSupport();
        if (isNative) {
            try {
                await redisClient.call('BF.RESERVE', key, errorRate, capacity);
                return true;
            } catch (err) {
                // Gracefully ignore if the static reservation block already exists
                return true;
            }
        }
        // Fallback Set logic does not require size allocation
        return true;
    }

    /**
     * Ingest an individual member ID into the protection filter.
     * @param {string} key - Filter Namespace
     * @param {string|number} item - Unique Member Identifier
     * @returns {Promise<boolean>} True if successfully written
     */
    async add(key, item) {
        if (!item) return false;
        const cleanItem = String(item).trim().toLowerCase();
        const isNative = await this._checkModuleSupport();

        try {
            if (isNative) {
                const res = await redisClient.call('BF.ADD', key, cleanItem);
                return res === 1;
            } else {
                // High-performance direct fallback using native Set Addition
                const res = await redisClient.sadd(key, cleanItem);
                return res === 1;
            }
        } catch (err) {
            console.error(`[BloomFilter] Ingestion failure on namespace ${key}:`, err.message);
            return false;
        }
    }

    /**
     * High-speed validation query: determines if the item definitely does NOT exist.
     * @param {string} key - Filter Namespace
     * @param {string|number} item - Queried Member Identifier
     * @returns {Promise<boolean>} True if potentially present, False if DEFINITELY absent
     */
    async exists(key, item) {
        if (!item) return false;
        const cleanItem = String(item).trim().toLowerCase();
        const isNative = await this._checkModuleSupport();

        try {
            if (isNative) {
                const res = await redisClient.call('BF.EXISTS', key, cleanItem);
                return res === 1;
            } else {
                const res = await redisClient.sismember(key, cleanItem);
                return res === 1;
            }
        } catch (err) {
            console.error(`[BloomFilter] Interception check error on namespace ${key}:`, err.message);
            // Fail-safe principle: return true to permit upstream cache/DB validation if filter fails
            return true;
        }
    }

    /**
     * Remove/Delete an individual member ID from the protection filter (if fallback standard Set is active).
     * @param {string} key - Filter Namespace
     * @param {string|number} item - Unique Member Identifier
     * @returns {Promise<boolean>} True if successfully removed
     */
    async remove(key, item) {
        if (!item) return false;
        const cleanItem = String(item).trim().toLowerCase();
        const isNative = await this._checkModuleSupport();

        try {
            if (!isNative) {
                // Remove from standard Redis Set
                await redisClient.srem(key, cleanItem);
            }
            // Note: Native Bloom filters (RedisBloom) do not support deletion,
            // but the database query fallback will correctly identify it as not blacklisted.
            return true;
        } catch (err) {
            console.error(`[BloomFilter] Removal error on namespace ${key}:`, err.message);
            return false;
        }
    }

    /**
     * Batch insertion for rapid collection population.
     * @param {string} key - Filter Namespace
     * @param {Array<string|number>} items - Array of Identifiers
     * @returns {Promise<boolean>} Operation completion indicator
     */
    async addBatch(key, items) {
        if (!items || !items.length) return false;
        const cleanItems = items.map(i => String(i).trim().toLowerCase());
        const isNative = await this._checkModuleSupport();

        try {
            if (isNative) {
                await redisClient.call('BF.MADD', key, ...cleanItems);
                return true;
            } else {
                await redisClient.sadd(key, ...cleanItems);
                return true;
            }
        } catch (err) {
            const msg = (err.message || '').toLowerCase();
            if (msg.includes('unknown command') || msg.includes('not available')) {
                // Runtime detection: if the batch command failed, downgrade to Sets
                this.useRedisBloom = false;
                console.warn(`⚠️ [BloomFilter] Command failure detected during batch operation. Falling back to Sets for namespace ${key}.`);
                return this.addBatch(key, items); // Retry with Set logic
            }
            console.error(`[BloomFilter] Batch population error on namespace ${key}:`, err.message);
            return false;
        }
    }

    /**
     * Automated Database Synchronization Helper.
     * Pulls core lookup indexes from persistent databases to populate/pre-warm memory filters.
     * Optimized to avoid blocking execution threads.
     */
    async syncFromDatabase() {
        console.log('🔄 [BloomFilter] Executing background database indexing for penetration protection...');
        try {
            // 1. Sync User IDs and primary search keys (mobile, email, uuid)
            await this.reserve(this.keys.USERS, 0.01, 200000);
            await this.reserve(this.keys.MOBILE, 0.01, 200000);
            await this.reserve(this.keys.EMAIL, 0.01, 200000);
            const users = await db.selectAll(TABLES.USERS, 'id, uuid, mobile, email', '', [], 'LIMIT 25000');
            if (users && users.length) {
                const members = [];
                const mobiles = [];
                const emails = [];
                for (const u of users) {
                    if (u.id) members.push(u.id);
                    if (u.uuid) members.push(u.uuid);
                    if (u.mobile) {
                        members.push(u.mobile);
                        mobiles.push(u.mobile);
                    }
                    if (u.email) {
                        members.push(u.email);
                        emails.push(u.email);
                    }
                }
                if (members.length) await this.addBatch(this.keys.USERS, members);
                if (mobiles.length) await this.addBatch(this.keys.MOBILE, mobiles);
                if (emails.length) await this.addBatch(this.keys.EMAIL, emails);
            }

            // 1b. Sync User profiles duplicate verification key (pancard)
            await this.reserve(this.keys.PAN, 0.01, 100000);
            const profiles = await db.selectAll(TABLES.USER_PROFILES, 'pancard', 'pancard IS NOT NULL AND pancard != ?', [''], 'LIMIT 25000');
            if (profiles && profiles.length) {
                const pancards = profiles.map(p => p.pancard).filter(Boolean);
                if (pancards.length) await this.addBatch(this.keys.PAN, pancards);
            }

            // 2. Sync Application keys (ID and Public Application Number)
            await this.reserve(this.keys.LOANS, 0.01, 100000);
            const loans = await db.selectAll(TABLES.LOAN_APPLICATIONS, 'id, lead_id, loan_account_number', '', [], 'LIMIT 25000');
            if (loans && loans.length) {
                const members = [];
                for (const l of loans) {
                    if (l.id) members.push(l.id);
                    if (l.lead_id) members.push(l.lead_id);
                    if (l.loan_account_number) members.push(l.loan_account_number);
                }
                if (members.length) {
                    await this.addBatch(this.keys.LOANS, members);
                    await this.addBatch(this.keys.APPLICATIONS, members);
                }
            }

            // 3. Sync Admin identifiers
            await this.reserve(this.keys.ADMINS, 0.01, 1000);
            const admins = await db.selectAll(TABLES.ADMINS, 'id, uuid, email, mobile', '', [], 'LIMIT 1000');
            if (admins && admins.length) {
                const members = [];
                for (const a of admins) {
                    if (a.id) members.push(a.id);
                    if (a.uuid) members.push(a.uuid);
                    if (a.email) members.push(a.email);
                    if (a.mobile) members.push(a.mobile);
                }
                if (members.length) await this.addBatch(this.keys.ADMINS, members);
            }

            // 4. Sync Blacklisted Customers (PAN and Mobile)
            await this.reserve(this.keys.BLACKLIST_PAN, 0.01, 100000);
            await this.reserve(this.keys.BLACKLIST_MOBILE, 0.01, 100000);
            const blacklist = await db.selectAll(TABLES.BLACKLISTED_CUSTOMERS, 'pan_card, mobile');
            if (blacklist && blacklist.length) {
                const pans = blacklist.map(b => b.pan_card).filter(Boolean);
                const mobiles = blacklist.map(b => b.mobile).filter(Boolean);
                if (pans.length) await this.addBatch(this.keys.BLACKLIST_PAN, pans);
                if (mobiles.length) await this.addBatch(this.keys.BLACKLIST_MOBILE, mobiles);
            }

            console.log('✅ [BloomFilter] Database pre-warming synchronization finalized.');
            return true;
        } catch (err) {
            console.error('❌ [BloomFilter] Automated DB sync exception encountered:', err.message);
            return false;
        }
    }
}

module.exports = new BloomFilterAdvanced();
