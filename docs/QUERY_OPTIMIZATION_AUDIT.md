# LOS/LMS Query Optimization Audit

Date: 2026-10-28  
Scope: Immediate Salary Software Frontend + Software Backend  
Constraint: No live EC2/RDS credentials in this workspace — Phase 0 evidence is **code + migration analysis**. Ops must run EXPLAIN on the loaded EC2 to confirm plans.

---

## Phase 0 — Why 1000+ cases EC2 is slower (same hardware)

Identical EC2/hardware does **not** imply identical latency once data exists. List/dashboard SQL cost grows with matching `tbl_loan_applications` rows.

| Rank | Hotspot | Evidence in code |
|------|---------|------------------|
| 1 | `COUNT(*)` every applications list page | `utils/infra/queryLib.js` + lean `countFrom` in `applicationQueryService.js` |
| 2 | Status-tab `GROUP BY` when `includeCounts=true` | `getApplicationCountsByStatus`; L1 was 60s |
| 3 | Default `status=all` + role status `IN` + `ORDER BY status_updated_at` | Comment in `applicationQueryService.js` (~227): large `IN` defeats composite index order |
| 4 | Dashboard full-table `GROUP BY` + sums | `dashboardService.js` |
| 5 | List-triggered UW/Ops auto-assign (was unbounded) | `allocationHelper.autoAssignOwners` |

### Migrations to verify on slow EC2

```sql
-- Must exist for queue sort indexes
SHOW INDEX FROM tbl_loan_applications
  WHERE Key_name IN (
    'idx_la_status_updated_at',
    'idx_la_status_status_updated',
    'idx_la_cm_status_updated',
    'idx_la_uw_status_updated',
    'idx_la_ops_status_updated',
    'idx_la_tele_status_updated'
  );
```

Source migrations: `151_application_status_updated_at.sql`, `175_performance_audit_indexes_v2.sql`, search indexes in `149_*`.

### Ops checklist (run on slow env)

1. `EXPLAIN` default list (`status=all`, sort `status_updated_at`, role `IN` if applicable).
2. `EXPLAIN` lean `COUNT(*)` and status `GROUP BY`.
3. Slow query log / Performance Insights during Applications list + Dashboard.
4. `innodb_buffer_pool_size` vs data+index size; CPU / IOPS while loading list.

---

## Phase 1 — Performance changes shipped in code

| Change | File | Effect |
|--------|------|--------|
| Status counts L1 TTL 60s → **180s** | `applicationCache.js` | Fewer full-table status regroups |
| Frontend: `includeCounts` only on **queue change**, not every refresh | `AdminApplications.jsx` | Leave-detail / visibility refresh skip status GROUP BY |
| Dashboard L1 TTL 30s → **120s** | `dashboardService.js` | Align with route `cacheMiddleware(120)` |
| List auto-assign throttle 45s → **90s** | `adminApplicationController.js` | Less background write contention |
| UW/Ops auto-assign **LIMIT 500** | `allocationHelper.js` | Match CM catch-up; no unbounded open backlog |

---

## Phase 2 — Catalog (risk ratings)

### Keep / optimize (critical)

| Object | Callers | Risk | Action |
|--------|---------|------|--------|
| `getAllLoanApplications` + lean COUNT | Admin list | critical | keep; monitor EXPLAIN |
| `getApplicationCountsByStatus` | List tabs / counts route | critical | keep; longer L1 |
| `getDashboardStats` aggregates | Dashboard | critical | keep; longer L1 |
| Detail section endpoints (kyc/bank/docs/cam) | Application detail | critical | keep |
| Ledger / repayments / disbursal / KYC tables | Core LMS | critical | **never delete** |
| Audit / activity / status history | Compliance | critical | **never delete** |

### Safe delete (confirmed zero frontend callers) — done this batch

| Object | Location | Evidence |
|--------|----------|----------|
| `adminAPI.getNotifications` / `markNotificationRead` stubs | `admin.js` | unused; loan stubs remain for MainLayout |
| `adminAPI.getAaConfigStatus` | `admin.js` | definition only |
| `adminAPI.exportDisbursalBatch` | `admin.js` | UI uses export-selected / MIS |
| `adminAPI.failDisbursal` | `admin.js` | definition only |
| `adminAPI.calculateApplicationCam` | `admin.js` | CAM uses save/submit |
| `adminAPI.getBlacklistUserSuggestions` | `admin.js` | definition only |
| `adminAPI.getCustomerHistory` | `admin.js` | UI uses `lookupCustomer` |
| `adminAPI.getLookupCities` | `admin.js` | definition only |
| `adminAPI.getApplicationStatusHistory` | `admin.js` | definition only |
| `adminAPI.getLoanBookMonthly` | `admin.js` | definition only |
| `adminAPI.getLoanLedger` | `admin.js` | definition only |
| `adminAPI.verifyProfessional` | `admin.js` | definition only |
| `adminAPI.verifyEmailDeliverability` | `admin.js` | definition only |
| `adminAPI.getSupportedDocumentTypes` | `admin.js` | definition only |
| `loanAPI.markNotificationRead` | `loan.js` | unused stub removed |
| `documentController.generateSignedDownloadUrl` | Backend | unexported helper; download verify path still uses HMAC inline |

### Needs-confirm (do not delete yet)

| Object | Reason |
|--------|--------|
| `caseController.escalateBreachedCases` | Useful SLA logic, **unwired** — wire to cron instead of delete |
| Backend routes still serving removed frontend wrappers (e.g. `/lookups/cities`, `/ledger/loan/:id`, blacklist suggestions) | Other clients / future UI may use them; deprecate after traffic check |
| Unused DB indexes | Only drop after `performance_schema` / unused-index report on prod |
| Unused tables/columns | Require dual confirmation + backup migration |

### Duplicate logic (merged / noted)

| Item | Notes |
|------|--------|
| Notification no-ops on admin + loan API | Removed unused admin copies; keep loan `getNotifications` for MainLayout |
| Doc COUNTs on list rows | Already gated behind `includeDocCounts` (not default) |

---

## Phase 4 — Validation checklist

- [x] Unit: `tests/panMaskingAndL1Cache.test.js` — L1 TTL assertions **pass** (180s / 30s / 60s). Pre-existing PAN mask format assertions still fail independently of this work.
- [x] Grep: removed `adminAPI` symbols have **zero** remaining callers in Frontend `src/`.
- [x] Code review: leave-detail list refresh + `onUpdate` invalidation paths unchanged by this batch.
- [ ] Applications list (super admin, CM, UW, Ops, telecaller) — **run on loaded EC2 after deploy**
- [ ] Open case → Overview / KYC / CAM approve / Actions status — **run on loaded EC2**
- [ ] Leave detail → list shows updated status — **run on loaded EC2**
- [ ] Dashboard KPIs load — **run on loaded EC2**
- [ ] Disbursal sheet / repayments / collections / reports smoke — **run on loaded EC2**
- [ ] Re-measure list p95 on 1000+ EC2 after deploy + confirm migrations 151/175

---

## Answer for “same EC2, different speed”

The loaded environment runs the **same queries over more rows**. Count + status aggregates + sort/join plans scale with case volume; an empty DB makes those nearly free. Confirm indexes (esp. migration 175), EXPLAIN the default list/COUNT/GROUP BY, review slow query log, and size InnoDB buffer pool to working set.
