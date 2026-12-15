# Derech Keva API v1: wing library (PR 1, not deployed to Production)

Members browse a library of wings, filter it, and reserve a seat in one. A seat becomes "connected" when the member signs in to the Wingpact app with the same verified e-mail (a later step). Nobody is ever assigned.

Server-only collections (no Firestore client rule, so no rules/indexes deploy):
- `clubWings/{id}`: the wing. `seats` is a map uid -> `{status: שמור|מחובר, expiresAt}`; it is the only source of the member count, is never returned, and is bounded by `capacity`.
- `clubWingSeats/{uid}`: the member's single seat pointer, with the verified lower-cased e-mail. Removed on account deletion (`releaseSeat`).

A reserved seat lasts 7 days (`RESERVATION_DAYS`); expired ones are ignored by the count, so there is no cron.

## Admin (`withAdmin`)
| Route | Purpose |
|---|---|
| `GET/POST /admin/club-wings` | list (counts only) / create draft |
| `GET/PUT /admin/club-wings/{id}` | read / edit (`revision`). Capacity cannot drop below current members; archived is final |
| `POST /admin/club-wings/{id}/status` `{action, revision}` | `publish` (needs `appWingId`), `close`, `reopen`, `archive` (empty, not open) |

Fields: name, description, region (צפון, חיפה והקריות, שרון, מרכז ותל אביב, ירושלים, דרום, ארצי), genderPolicy (נשים, גברים, מעורב), ageMin/ageMax (18-120 or none), capacity (2-100, default 25), appWingId (the wing's id in the Wingpact app).

## Member (`withAuth`)
| Route | Purpose |
|---|---|
| `GET /club-wings?region=&gender=&age=` | open wings (and the caller's own). Filters come from the query only; ארצי and מעורב always match |
| `GET /club-wings/{id}` | one wing (404 for draft/archived, closed only for its members) |
| `PUT /club-wings/{id}/membership` `{joined}` | join: needs active club membership + verified e-mail; 409 `wing_full` / `already_in_wing` / `wing_closed`. With `switch: true` a reserved seat in another wing moves to this one atomically (409 `linked_switch_unavailable` once connected). Leave: cancels a reserved seat; 409 `linked` once connected in the app |
| `GET /me/club-wing` | the caller's own seat |

Responses carry `memberCount` and `capacity` only. `CLUB_WING_APP_URL` (env) is returned as `appUrl` on join.

## Internal link endpoints (server-to-server, PR 3a)
Used only by the Wingpact app backend. Header `x-club-link-secret` must equal env `CLUB_LINK_SECRET` (min 24 chars). Without the env var every route answers 404; wrong secret 401. No CORS. Rate limit 120/min.
- `POST /api/v1/internal/club-link/resolve {email}` -> `{link: {clubWingId, appWingId, wingName, seatStatus, clubUid} | null, reason?}` (read-only; reasons: none, expired, closed, not_entitled).
- `POST /api/v1/internal/club-link/confirm {email, appUid}` -> seat becomes "מחובר", never expires, remembers `appUid`. Idempotent for the same appUid; 409 `already_linked` / `expired`; 404; 403 `not_entitled`.
- **E-mail ownership proof (for app accounts with an unverified e-mail):** `POST /api/v1/me/club-wing/link-token` (member, live seat, active membership, published wing) -> `{ token, url, expiresAt }`; token is 43 chars, valid 30 minutes, stored only as a SHA-256 in `clubLinkTokens/{hash}` bound to the seat uid, e-mail and wing, at most 10 per hour per member; `url` is `CLUB_WING_APP_URL` + `?club=<token>` when that env is set. `resolve` and `confirm` accept an optional `proof`: it must match the seat and the e-mail, else `resolve` answers `{link:null, reason:"bad_proof"}` and `confirm` 403 `bad_proof`. `confirm` consumes the token in the same transaction as the seat change (a failed transition does not burn it); the same `appUid` may repeat (retry), another one may not. A used token is accepted by `resolve` only together with that `appUid`. Without `proof` nothing changes. Old token documents are not deleted yet (a Firestore TTL policy on `expiresAt` can do it).
- `POST /api/v1/internal/club-link/disconnect {appUid}` -> `{released}`; frees the seat. Idempotent.
The e-mail is the verified lower-cased address stored on the seat; the caller takes it from a verified token. Nothing calls these yet.

## App server: link with an e-mail ownership proof
`POST /api/club/link` (Wingpact app backend) accepts an optional JSON body `{ "proof": "<43-char token>" }`. It is read only when the signed-in account's e-mail is NOT verified. The e-mail used is always the one in the caller's own ID token; the club checks that the proof belongs to exactly that e-mail and seat (`resolve` with `{email, proof, appUid}`, then `confirm` with `{email, appUid, proof}`). A verified e-mail never sends the proof. Answers: `{linked:true...}`, or `{linked:false, reason:"bad_proof"}` so the client can drop a dead token. Without a proof an unverified e-mail behaves as before (no link, no club call).

## App client: carrying the proof
`components/club/ClubProofCapture` (root layout) reads `?club=<token>` on any page, keeps it in sessionStorage (`clubProof`, this tab only) and removes it from the address bar. `ClubLinkSync` sends it as `{proof}` to `/api/club/link`, skips the once-per-session guard while a proof is stored, and drops the proof as soon as the server answers anything but `retry`. Helpers and tests: `lib/club/proofStore.ts`.
