# /api/v1 sessions (Derech Keva meetings + activity board)

Server-only collection `clubSessions/{id}` (no Firestore client rule, no rules deploy). Registration = `attendeeIds[]` inside the session doc, written in one transaction with the capacity check, so parallel requests cannot double-register or exceed capacity (proven on the emulator: 8 parallel requests for 3 places -> exactly 3; 5 duplicates of one member -> 1). Members never receive `attendeeIds`. Account deletion removes the uid from every session (`purgeUserData`).

Time: admin enters `date` + `time` as Asia/Jerusalem wall clock; the server stores `startsAt` (UTC) and validates it round-trips (a non-existent DST time is refused). The API always returns `tz: "Asia/Jerusalem"`.

Entitlement: same `canAccess` as content (free / active membership grant / purchase grant keyed by the session id). Grants are the Staging-only stand-ins from `/admin/grants` until billing/entitlements are active.

| Route | Who | Purpose |
|---|---|---|
| GET/POST `/admin/sessions` | admin | list all / create draft |
| GET/PUT `/admin/sessions/{id}` | admin | detail with attendees / edit (revision check; capacity cannot go below registered) |
| POST `/admin/sessions/{id}/status` | admin | publish / unpublish (only with 0 registered) / cancel |
| POST `/admin/sessions/{id}/recording` | admin | after the session started: creates or updates an ordinary library item (kind הקלטה, session's access) and links it |
| GET `/sessions` | member | board: upcoming first, recent past (60 days), cancelled only if registered |
| GET `/sessions/{id}` | member | one session |
| PUT `/sessions/{id}/registration` `{registered}` | member | idempotent register/unregister (403 not_entitled, 409 session_full / session_ended / session_cancelled) |

Join link: only for an entitled, registered member while the session is published and not ended. Recording reference: only when the library item itself is readable by the caller.

Reminders (not built): `reminderOffsetsMin` ([1440, 60]) is stored on every session; a future job can read upcoming published sessions and their `attendeeIds`. No provider, no sending.
Backlog: waitlist, bundling a paid session with its recording, notifying registered members when time/link changes, calendar (ICS) export.
