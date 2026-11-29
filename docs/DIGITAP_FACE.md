# Digitap Face Match + Liveness (FMFL v4)

Guides: Face-Liveness v4 (18 Mar 2026) · Face Match v4 (24 Mar 2026).

Replaces Digio `facematch` / `liveness` for KYC step 4 and magic selfie.

## Env

```bash
DIGITAP_FACE_LIVE_ENABLED=true
DIGITAP_FACE_BASE_URL=https://svcdemo.digitap.work   # prod: https://svc.digitap.ai
# DIGITAP_FACE_CLIENT_ID=     # optional; falls back to DIGITAP_CLIENT_ID
# DIGITAP_FACE_CLIENT_SECRET=
```

Auth: **`Authorization: Basic`** Base64(`client_id:client_secret`).

Hosts are the **svc** family (same as Credit Analytics), not `api.digitap.ai`.

## Endpoints

| Call | Path |
|------|------|
| Liveness | `POST /fmfl/v4/face-liveness` (`input_image` + `client_ref_num`) |
| Match | `POST /fmfl/v4/face-match` (`input_image1` selfie, `input_image2` Aadhaar) |

Transport: multipart/form-data. Deepfake (`allow_deepfake`) is **not** sent (restricted feature).

## Behaviour

- Match threshold: **85** (Digitap `same_face_confidence` 0–1 is scaled ×100)
- Success match: `is_same_face` or score ≥ 85 → `face_match_status=matched`, `wf_source=DIGITAP_FACE_MATCH`
- Success live: `is_live` → `liveness_check=1`, `wf_source=DIGITAP_LIVENESS`
- Image guidance: min ~300×300, face ~75% of frame; match payload under 4MB
- Digio face APIs are not called from `kycService`

## Staff flow

KYC tab step 4 → **Match photo** / **Check live photo** (unchanged buttons). Magic selfie retake still runs liveness then face match.
