# Server scaling & PM2 guide

Use this when the client upgrades EC2 / VPS size (e.g. 2 GB → 4 GB → 8 GB).  
Default config in `ecosystem.config.js` is tuned for **2 GB RAM / 2 vCPU**.

PM2 reference: [Ecosystem file](https://pm2.io/docs/runtime/reference/ecosystem-file/)

---

## Quick decision table

| Server RAM | API `exec_mode` | API `instances` | `max_memory_restart` | MySQL `connectionLimit` | Notes |
|------------|-----------------|-----------------|------------------------|-------------------------|--------|
| **2 GB** (current default) | `fork` | `1` | `400M` | `10` | Do **not** use cluster |
| **4 GB** | `cluster` | `2` | `450M` each | `20` | First scale step |
| **8 GB** | `cluster` | `2`–`4` | `500M` each | `30`–`40` | Match instances × ~10 connections |
| **16 GB+** | `cluster` | `4`–`8` | `600M` each | `50`–`80` | Consider separate worker server |

**Rule of thumb:** `connectionLimit ≈ API instances × 10` (never exceed RDS `max_connections` budget).

---

## What runs on the server

| PM2 app | Purpose | Scale with API? |
|---------|---------|-----------------|
| `fintech-api` | HTTP API + admin | Yes — main scaling target |
| `fintech-workers` | RabbitMQ background jobs | Optional: 1 → 2 on 8 GB+ if queue backs up |
| `fintech-scheduler-morning` | Cron 10:00 | Always **1** instance |
| `fintech-scheduler-evening` | Cron 18:00 | Always **1** instance |

Never run multiple scheduler instances — cron would fire twice.

---

## Tier 1 — 2 GB (default / small production)

**When:** Launch, &lt; ~50 concurrent admin users, low loan volume.

### `ecosystem.config.js` — `fintech-api`

```js
exec_mode: 'fork',
instances: 1,
max_memory_restart: '400M',
node_args: '--max-old-space-size=384',
```

### `config/database.js`

```js
connectionLimit: 10,
```

### Redis

- Upstash serverless TCP is enough.
- L1 cache is in-process — **one worker** = best hit rate.

### Credit decision (on-demand)

- Rule-based BRE + Income-Bureau eligibility runs when an admin clicks **Run credit decision**.
- See **[BRE_CREDIT_DECISION.md](./BRE_CREDIT_DECISION.md)** and **[INCOME_BUREAU_ELIGIBILITY.md](./INCOME_BUREAU_ELIGIBILITY.md)**.

### Commands

```bash
npm run verify:cache
npm run pm2:start
pm2 save
```

Verify: `pm2 list` → **one** `fintech-api`, mode **fork**.

---

## Tier 2 — 4 GB (recommended first upgrade)

**When:** Admin list feels slow under load, CPU often &gt; 70%, or 100+ daily active staff sessions.

### Change `ecosystem.config.js` — `fintech-api`

```js
exec_mode: 'cluster',
instances: 2,
max_memory_restart: '450M',
node_args: '--max-old-space-size=432',
merge_logs: true,  // required in cluster — one log file per stream type
```

### Change `config/database.js`

```js
connectionLimit: 20,
```

### Apply on server

```bash
cd /var/www/LendigoMicroCare/LendigoMicro-Backend
git pull
npm ci --omit=dev

# Replace running process with new ecosystem (important after fork → cluster)
pm2 delete fintech-api
npm run pm2:start
npm run pm2:save
pm2 list
```

Expected:

```
fintech-api │ cluster │ 2 │ online
```

### Cache behaviour with 2 workers

- **L1** is per process — first request on each worker may be `MISS`, then `HIT-L1`.
- **L2 (Redis)** is shared — repeat requests usually `HIT-L2` across workers.
- This is normal; Redis is more important after scaling.

### Health check

```bash
npm run verify:cache
```

Repeat same admin list URL twice — expect `X-Cache: HIT-L1` or `HIT-L2` on second call.

---

## Tier 3 — 8 GB

**When:** Multiple telecallers + credit team online together, BRE/collection peaks.

### `ecosystem.config.js` — `fintech-api`

```js
exec_mode: 'cluster',
instances: 4,           // or 2 if CPU is still low
max_memory_restart: '500M',
node_args: '--max-old-space-size=480',
```

### `config/database.js`

```js
connectionLimit: 40,    // if instances: 4
```

### Workers (optional)

If RabbitMQ queue grows (`fintech-workers` logs show backlog):

```js
// fintech-workers — only if 8 GB and stable API memory
instances: 2,
exec_mode: 'cluster',   // or keep fork with 1 until needed
max_memory_restart: '500M',
```

Start with **one** worker process; add a second only after measuring queue depth.

---

## Tier 4 — 16 GB+ / high traffic

**When:** Thousands of applications/month, many parallel admin users, separate reporting load.

### API

```js
exec_mode: 'cluster',
instances: 4,   // start here; max 8 if 16 GB and CPU-bound
max_memory_restart: '600M',
node_args: '--max-old-space-size=512',
```

### Database

- `connectionLimit: 50`–`80` (check RDS `max_connections`).
- Prefer **RDS read replica** for heavy MIS/analytics before adding more API workers.

### Architecture split (best practice at this size)

| Component | Suggestion |
|-----------|------------|
| API server(s) | PM2 cluster `fintech-api` |
| Workers | Same box or **second** small instance for `fintech-workers` only |
| MySQL | RDS with backups + Performance Insights |
| Redis | Upstash Pro or dedicated Redis if cache volume is high |
| Frontend | S3 + CloudFront (static) |

---

## Step-by-step: migrate from small → big server

### A. Resize in place (same EC2, more RAM)

1. Stop traffic spike window (optional).
2. Resize instance in AWS console (stop → change type → start).
3. SSH in, `git pull` latest code.
4. Edit `ecosystem.config.js` + `database.js` per tier above.
5. `pm2 delete fintech-api && npm run pm2:start && pm2 save`
6. `npm run verify:cache`
7. Smoke test: admin login, applications list, open one loan, disbursement read-only check.

### B. New bigger server (blue/green)

1. Provision new instance, install Node, clone repo, copy `.env`.
2. `npm ci --omit=dev && npm run prod:deploy`
3. Configure tier in `ecosystem.config.js`, `npm run pm2:start`, `pm2 save`.
4. Point DNS / load balancer to new server.
5. Decommission old instance after 24h monitoring.

---

## Watch vs reload (production)

Production keeps **`watch: false`**. Code/config changes do **not** auto-restart the process from the filesystem — that avoids mid-request reloads and thrashing on log/upload writes.

| Environment | How processes pick up code |
|-------------|----------------------------|
| **Production** | Deploy-triggered `npm run pm2:reload` (zero-downtime ecosystem reload + `--update-env`) |
| **Local API** | `npm run start:dev` (nodemon) |
| **Local PM2 only** | `PM2_WATCH=1 pm2 start ecosystem.config.js` — still ignores `logs`, `uploads`, `tmp`, `temp`, `coverage`, `node_modules`, `.git`, `*.log` |

### Manual verification checklist

1. With default env (`PM2_WATCH` unset): edit a `.js` file under the API — **no** PM2 restart.
2. Run `npm run pm2:reload` — API stays up; workers reload with the same ecosystem.
3. With `PM2_WATCH=1` locally: touching `logs/` or `uploads/` must **not** restart; a source `.js` change may reload.

---

## PM2 commands cheat sheet

| Task | Command |
|------|---------|
| First start | `npm run pm2:start` |
| After code deploy | `npm run pm2:reload` |
| After `.env` change | `npm run pm2:reload` or `npm run pm2:restart` (both reload the full ecosystem) |
| Save for reboot | `npm run pm2:save` |
| Logs | `npm run pm2:logs` |
| Status | `npm run pm2:status` |
| Fix wrong cluster count | `pm2 delete fintech-api` then `npm run pm2:start` |

`npm run pm2:restart` and `npm run pm2:reload` both run `pm2 reload ecosystem.config.js --env production --update-env` so API **and** workers pick up code/env. Changing `instances` / `exec_mode` still needs `pm2 delete fintech-api` then `npm run pm2:start` when reload alone is not enough.

---

## Monitoring after scale-up

| Signal | Action |
|--------|--------|
| `pm2 list` memory near `max_memory_restart` | Lower instances or raise RAM |
| RDS CPU &gt; 80% | Indexes, slow queries, read replica — not more API workers |
| `X-Cache` always `MISS` | Run `verify:cache`, check `REDIS_HOST` / `REDIS_PORT` |
| Duplicate cron jobs | Schedulers must stay `instances: 1` |
| `ER_CON_COUNT_ERROR` | Lower `connectionLimit` or raise RDS `max_connections` |

### Useful commands

```bash
pm2 monit
pm2 list
free -h
npm run verify:cache
```

---

## Environment variables (all tiers)

Same `.env` structure; scale does not change Redis shape:

```env
REDIS_HOST=your-host.upstash.io
REDIS_PORT=6379
REDIS_PASSWORD=your_token

UPSTASH_REDIS_REST_URL=https://your-host.upstash.io
UPSTASH_REDIS_REST_TOKEN=your_token
```

After any `.env` edit: `npm run pm2:reload`.

---

## Rollback to 2 GB settings

If OOM or instability after scale-up:

```js
// ecosystem.config.js — fintech-api
exec_mode: 'fork',
instances: 1,
max_memory_restart: '400M',
node_args: '--max-old-space-size=384',
```

```js
// database.js
connectionLimit: 10,
```

```bash
pm2 delete fintech-api
npm run pm2:start
pm2 save
```

---

## Related docs

- [PRODUCTION_DEPLOYMENT.md](./PRODUCTION_DEPLOYMENT.md) — first deploy, migrations, cache check
- [ecosystem.config.js](../ecosystem.config.js) — live PM2 config (default = 2 GB tier)
- [BRE_CREDIT_DECISION.md](./BRE_CREDIT_DECISION.md) — rule-based credit pipeline
- [INCOME_BUREAU_ELIGIBILITY.md](./INCOME_BUREAU_ELIGIBILITY.md) — ICR / bureau eligibility
