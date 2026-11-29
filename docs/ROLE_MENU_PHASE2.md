# Role Menu — Phase 2 Backlog

Phase 1 wired **existing** backend routes into a role-based sidebar ([`frontend/src/config/adminNavigation.js`](../frontend/src/config/adminNavigation.js)). The items below are **not implemented** because no dedicated backend API exists yet. Do not add sidebar links until the backend is built.

## Leads

| Menu item | Why deferred | Proposed backend |
|-----------|--------------|------------------|
| Callback queue | Call logs exist but no list filtered by `follow_up_date` | `GET /admin/leads/callback?dueBefore=today` |
| Document received | Email notification only; no queue | Flag when docs complete + `GET /admin/leads/document-received` |

## Sanction

| Menu item | Why deferred | Proposed backend |
|-----------|--------------|------------------|
| Hold process | No `hold` status or sanction sub-state | New status or BRE manual state |
| Not required | No decision type | BRE / manual review enum value |

## Payment

| Menu item | Why deferred | Proposed backend |
|-----------|--------------|------------------|
| Generate payouts | Disbursement is per application only | Payout batch table + export + approval |
| Channel downtime | Not in codebase | Payment channel config + downtime windows |

## Reports

| Menu item | Why deferred | Proposed backend |
|-----------|--------------|------------------|
| Document report | Per-application document download only | `GET /admin/reports/documents` aggregate |
| Reloan pending | Eligibility is per-user on profile | `GET /admin/reports/reloan-pending` |

## Approval

| Menu item | Why deferred | Proposed backend |
|-----------|--------------|------------------|
| Refund queue | Super-admin ledger adjustment only | Refund request maker-checker workflow |

## Platform

| Feature | Why deferred | Proposed backend |
|---------|--------------|------------------|
| Dynamic menus from Role Management | Sidebar uses static config + `roles` arrays | `menu_code` on `tbl_role_permissions` + API |
| Enforce `roleService.canAccessStatus()` on updates | Status changes use hardcoded role checks in `adminLoanService.js` | Wire DB `next_statuses` end-to-end |
| Collection buckets API | Frontend stub references `/admin/collection/buckets` | Implement or remove client call |

## Repeat customer vs reloan

- **Repeat customer** (Phase 1): `is_repeat_customer` on application list — prior disbursed/closed loan before this application. Filter: `GET /admin/applications?repeat=1`.
- **Reloan eligibility**: separate credit-policy check on user profile; not the same as the list badge. Requires Phase 2 report API above.

## Deploy notes (Phase 1)

```bash
# Backend — role status access for operations_manager / collection_manager
cd fintech-backend && npm run migrate   # 070_role_menu_status_access.sql

# Frontend — rebuild admin UI
cd frontend && npm run build
```
