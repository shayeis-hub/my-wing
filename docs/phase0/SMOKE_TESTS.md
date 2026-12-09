# Smoke tests (staging, then production test account after approval)
Use synthetic accounts only. Mark each: Web / Android / iOS.

## Accounts and entitlements
- [ ] Register email+password (personal) -> user doc created, onboarding works. W A I
- [ ] Register as dietitian (business). W
- [ ] Google sign-in new + existing. W A I
- [ ] Apple sign-in incl. "Hide my email" and no-email case. I
- [ ] Sign-out/in persists wing, profile, trial start unchanged.
- [ ] Verify-email banner appears for password users only; send + "I verified" works.
- [ ] Legacy grandfathered email still premium (legacyEmailTrust default) ; UID list path works after script.
- [ ] Dietitian free trial: activate once OK; second time 409; paid plan request 403.
- [ ] repair-trial: no change for normal coach.
## Wings and coach link
- [ ] Create wing, invite by token, join (2nd account); free-plan member cap enforced.
- [ ] Dietitian private invite -> client joins -> coachAccess has coachId+consentAt; coach sees client data and menu.
- [ ] Coach remove-client: only real clients; arbitrary uid returns 403.
- [ ] Book wing creation only with bookAccess; join grants book access as before.
- [ ] Challenge: member cannot finish before end date; owner can; auto-finish after end date awards trophies.
## Media (real signed URLs)
- [ ] Upload meal photo -> stored doc has imagePath, no imageURL; own view shows image. W A I
- [ ] Wing-mate sees the photo; non-member gets no image (network tab: sign endpoint omits item).
- [ ] After wing-mate leaves the wing, a fresh load no longer shows it; old URL stops working within 5 minutes.
- [ ] Image still displays after leaving the page open > 5 min (auto-renew).
- [ ] Feed post with image; non-image upload to posts rejected.
- [ ] Dietitian sees client meal photos in client view and chat.
- [ ] Re-analyze a saved meal (imagePath) works; foreign path rejected 400.
- [ ] Direct bucket URL without signature -> 403; SDK getDownloadURL on meals/posts denied.
- [ ] Legacy doc with only imageURL (seed one) still displays; backfill dry-run lists it; apply sets imagePath; rotation refuses while any doc lacks imagePath.
## AI quotas
- [ ] Free: 3 photos + 10 text per day then 403; premium 15 / 30; close-day 3/day (429 after). Change config/limits and see effect within ~60 s.
## Account deletion (Apple requirement)
- [ ] Delete account end to end: Firestore user doc + subcollections, Storage files, Auth user gone; re-registration works. I A W
## Rules/regression
- [ ] User cannot write own subscription/coachAccess/bookAccess/coach/role (console test or app).
- [ ] dailyUsage client write denied; config/limits not readable.
## Webhooks (sandbox)
- [ ] RevenueCat sandbox purchase -> premium; replay same event -> skipped; older EXPIRATION after newer RENEWAL -> skipped.
## Environment isolation
- [ ] Preview build refuses to start against production project (BLOCK flag); admin SDK refuses prod outside production.
- [ ] Preview deployment writes appear in staging project only.
## Native shells
- [ ] Android + iOS shells load site, push token registration works, camera upload works, notifications deep link.
