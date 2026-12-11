# Weight is personal data (standing decision, 2026-12-10)

1. Weight history belongs to the user, not to a wing. It must survive leaving or switching wings.
2. Weight is never shown to other wing members, directly or via derived values (PRIV-01).
3. Wing-readable documents (wing check-ins, feeds, member views) never carry weight.
   - `saveCheckin` strips `weightKg` at the lowest layer; callers must not pass it (guard test `tests/api/s13-checkin-weight.test.ts`).
   - Legacy `checkins.weightKg` values may still exist in old documents; no code reads or displays them. They are scrubbed in S-13 step 3 (needs separate approval).
4. A user's own weight is read only from `weightLogs` (owner-only by rules since S-13 step 1) and, from M4 step 2-3, from the personal store `users/{uid}/trackWeights` via `/api/v1`.
5. Coach access to a client's weight is server-side only, under a valid coach relationship and the consents required; it reads weight logs, never check-ins.
6. Group figures derived from weight need k >= 3 members and consent (S-13 step 5).
7. Rules changes (`firestore.rules`) made for privacy are part of every future deploy source. `main`, `m4/*` and the S-13 branches must all contain the S-13 step 1 weightLogs rule; a rules deploy from a branch without it would reopen the hole. The rules test suite fails if it is missing.

Open items: B-1 (listener after leaving a wing), B-2 (history read per current wing) in `BACKLOG-WINGPACT.md`.
