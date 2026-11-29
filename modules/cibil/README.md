# CIBIL TUDF outbound reporting

Production pipeline for TransUnion CIBIL TUDF file generation from LOS data.

## Flow

LOS extract → normalize → code map → canonical model → validate → TUDF build → hash/store → download/submit

## Admin UI

`/admin/cibil` — Excel-style **Data Submission Form** (Header Segment + PN/ID/PT/EC/PA/TL grid).

## APIs (admin auth required)

| Method | Path |
|--------|------|
| GET | `/api/v1/cibil/header-defaults` |
| POST | `/api/v1/cibil/reporting-cycles` |
| GET | `/api/v1/cibil/reporting-cycles` |
| POST | `/api/v1/cibil/reporting-cycles/:id/load` |
| GET | `/api/v1/cibil/reporting-cycles/:id/grid` |
| GET | `/api/v1/cibil/reporting-cycles/:id/validation-errors` |
| POST | `/api/v1/cibil/reporting-cycles/:id/generate` |
| GET | `/api/v1/cibil/reporting-cycles/:id/download` |
| POST | `/api/v1/cibil/reporting-cycles/:id/submit` |

## Config (.env)

- `CIBIL_MEMBER_ID`, `CIBIL_SHORT_NAME`, `CIBIL_CYCLE_IDENT`, `CIBIL_AUTH_METHOD`
- `CIBIL_REPORTING_PASSWORD` (never logged)
- `CIBIL_SPEC_LOADED=true` only after official spec under `modules/cibil/spec/`
- Gender: Female=`01`, Male=`02` via `tbl_cibil_code_mappings`

## Migration

`migrations/132_cibil_reporting_cycles.sql`

## Tests

`npm test -- tests/cibilTudfPipeline.test.js`
