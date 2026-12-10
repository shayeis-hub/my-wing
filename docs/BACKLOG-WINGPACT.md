# Wingpact backlog (technical debt found during Derech Keva M4 work)

Priority: P1 = before real members join the club beta; P2 = soon.

| # | Item | Pri | Notes |
|---|---|---|---|
| B-1 | Snapshot listener stays active after leaving a wing and logs `permission-denied` | P2 | Seen 2026-12-10 on staging after "leave wing" (console: Uncaught Error in snapshot listener ... permission-denied). The listener on the old wing's data is not unsubscribed when `user.wingId` changes/clears. Fix: unsubscribe in the effect cleanup keyed on wingId, and guard on wingId. Add a test that leaving a wing produces no listener errors. Not related to weightLogs (those use getDocs). |
| B-2 | Weight history is read from the CURRENT wing only (`getWeightHistory(wingId, uid)`) | P1 | After leaving or switching wings the app shows empty history although the data exists and the owner can still read it. Required by the ownership principle: personal weight history must not depend on a wing. Fixed structurally by M4 step 2-3 (personal store); until then an interim fix could query all of the user's wings. |
| B-3 | `firestore.indexes.json` drift vs Production console | P2 | `weightLogs(userId,date)` existed only in the Production console; added to the file 2026-12-10 (staging only). Run an index diff (`firebase firestore:indexes` vs file) for the others before the next index deploy. |
| B-4 | Check-in page shows wing-mates' weight ("המבנה היום" card) | P1 (S-13) | Comes from checkins.weightKg. Removed by S-13 steps 2-4 (see S-13 plan). |
| B-5 | Public Firebase API key restrictions unverified | P2 | See docs below: keys are public by design but should be restricted; the API Keys API is not enabled for the projects, so verification is manual in the console. |
| B-6 | `.env.vercel.tmp` was tracked (expired token) | done | Untracked 2026-12-10, ignored. |
