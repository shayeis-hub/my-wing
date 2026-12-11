# Content module merge record (2026-12-11)

- my-wing main: merge commit 578e82b (PR #2, branch m5/content-api, includes M2-M4 stack; main merged into the branch first, one docs conflict in BACKLOG-WINGPACT.md resolved by keeping B-1..B-8).
- Portal main: merge commit d5d4ea2 (habit-club-portal PR #1, branch cms/content-library).
- Tests before merge (merged state, local, JDK 21): test:all emulators 7 files / 74 tests and 20 files / 182 tests, tsc clean. Content e2e on emulators 33/33.
- CI after merge: my-wing CI green on 578e82b; portal CI (build-and-test, browser-qa) green on d5d4ea2.
- Production: no new build. my-wing main pushes create a Production entry with status Canceled (ignored build step); the last Ready Production deployment is unchanged. Portal has no Git deployments (vercel.json and project setting).
- Test grants endpoint (POST /api/v1/admin/grants): 404 unless the emulator or the Staging Firebase project; covered by a unit test.
- Not done on purpose: no rules deploy, no firestore.indexes.json deploy (the weightLogs index in the file already exists in the Production console), no migration.
- Temporary Vercel protection-bypass key: created and revoked on 2026-12-11; removed from the portal .env.local.
