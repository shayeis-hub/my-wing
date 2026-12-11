# M4 migration plan: wing-scoped tracking -> personal store (NOT executed)

Code: lib/server/v1/migration.ts (pure, tested in tests/api/v1-migration.test.ts). No real data has been read or written.

## Mapping
- wings/*/meals/{id} -> users/{uid}/trackMeals/legacy_{wingId}_{id}
- wings/*/weightLogs/{id} -> users/{uid}/trackWeights/legacy_w_{wingId}_{id}
- wings/*/checkins/{uid_date} -> users/{uid}/trackCheckins/{date} (several wings same day: later createdAt wins); its weightKg -> a private weight record, never a check-in field.
- Every migrated doc carries `migratedFrom {wingId,id,kind}`. Legacy docs are never modified or deleted.

## Stages (each needs separate approval)
0. (done) Plan + tests. 1. Staging dry-run on synthetic data. 2. Production dry-run: read-only, writes a report (counts per user, quarantine list) to a local file; nothing written.
3. Backup: Firestore export of wings/* and users/* to a bucket with retention. 4. Apply in batches per user (idempotent; safe to re-run or stop). 5. Verification. 6. Dual-write cutover (app change, behind a flag) with a recorded cutover timestamp. 7. Only later: stop reading legacy.

## Integrity verification (after apply)
- Accounting: every legacy doc is written or quarantined (`verifyAccounting`); per-user counts and a checksum of (date, calories/weightKg) per kind compared legacy vs personal.
- Quarantine: missing uid, uid not in Auth, check-in id/uid mismatch, bad shape. Reviewed by a human; never auto-attributed.
- Spot checks: 20 random users compared field by field.

## Rollback
- Before cutover: delete documents carrying `migratedFrom` (nothing else is touched); legacy data is intact, so the app is unaffected.
- After cutover (dual-write): native documents (no marker) are kept; rollback replays them into the legacy collections by id before removing marked docs (MIG-03: the "never delete native" half is tested now; the replay half is built and tested at stage 6).
- Triggers: any verification mismatch, a user report of missing data, or error rate above baseline.

## Risks
Legacy data quality (unknown), large wings (batch size), Firestore write cost (inside the free quota at current scale: measure in the dry-run), concurrent writes during apply (apply is per user, legacy docs are immutable inputs).
