# M4 step 2a: weight dual-write (flag OFF by default)

Scope: weight only. No backfill, no rules, no indexes, no migration, no Production change.

## Flag
`NEXT_PUBLIC_PERSONAL_WEIGHT_DUAL_WRITE=1` at BUILD time turns it on. Unset (default) = previous behaviour, zero `/api/v1` calls (tests/api/weight-flag-off.test.ts). Do not set it in Production.

## Write path (`saveWeightLog`)
1. Legacy write `wings/{wingId}/weightLogs/{uid}_{date}` (unchanged, still the source of truth).
2. Flag on: `PUT /api/v1/me/weights/legacy_w_{wingId}_{uid}_{date}` (upsert). The id is the one the M4 migration plan would produce, so a later backfill updates the same document instead of duplicating it. The server binds the id to the caller uid and the body date.
- Legacy fails: error surfaces as today, the personal store is untouched.
- Personal fails after legacy succeeded: `WeightPartialSaveError` (never silent: the check-in page shows a toast and still updates the profile weight). The latest value per id is kept in localStorage (`wp_pending_weight_*`) and re-sent by `flushPendingWeights` (runs with the version guard) or by saving again. Same id = upsert, so no duplicates; a newer save replaces the pending value; another user's pending value is never sent.

## Read path (`getOwnWeightHistory`)
Flag on: wing weight logs (all the user's wings) + `GET /api/v1/me/weights` (paged), merged by `mergeWeightLogs`: one entry per date, latest write wins, sorted by date. A personal-read failure marks the history `partial`. After leaving a wing the personal history remains.

## Privacy
Weight is only written to `users/{uid}/trackWeights`. The wing feed never carries weight, with or without sharing consent. Revoking sharing stops exposure of other data and does NOT delete the personal record (tested).

## Open
- UI text `checkin_weight_personal_pending` (he/en) needs approval before the flag is ever enabled live.
- Backfill (stage 2b), flag rollout plan, and S-13 steps 4-5 / rules (stage 3) are separate approvals.
- A deleted weight is not propagated (the app has no weight-delete flow today).
