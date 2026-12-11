# /api/v1 identity endpoints (M3, not deployed to Production)

- GET /api/v1/me : caller's profile, roles, entitlements (SHADOW, informational only).
- GET/PATCH /api/v1/me/preferences : sharing (default: share nothing) and notifications. PATCH needs the current `revision` (409 on mismatch), strict schema, rate limited (30/min), one append-only consent entry per changed sharing key.
- Auth: Firebase ID token (Bearer). uid only from the token. Errors: { code, message, requestId }.
- CORS: exact allowlist in env V1_ALLOWED_ORIGINS (comma separated). Unset = nothing allowed. Never credentials. Set it ONLY for Preview/Staging until Production is approved.
- Data: users/{uid}/clubPrefs/main and users/{uid}/consents/* are server-only (no client rule), removed by account deletion (recursiveDelete). No rules change, so no firebase deploy needed.
- Not in this step: profile photo contract (SSRF/size/MIME validation) and portal-side Firebase Auth wiring.
