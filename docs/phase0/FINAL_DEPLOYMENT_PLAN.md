# Phase 0 - final deployment plan (supersedes section 6 of PHASE0_FINAL_REVIEW.md)
Branch `security/phase0` @ HEAD (8 commits over 957c1dd). Nothing merged/deployed/rotated.

## Verification state
96/96 tests (rules+integration 37 on emulators, API 59), tsc clean, `next build` compiled on Next 15.5.29.

## npm audit (production deps), before -> after
Before: 6 critical / 13 high / 11 moderate. After: **0 critical** / 8 high / 11 moderate.
Fixed: next 15.3.9 -> 15.5.29 (the real exposure: image optimizer RCE, middleware bypass, SSRF, DoS; our app is served by Vercel and uses next/image remotePatterns),
@capacitor/android+ios -> 8.6.3 (remote content via proxy path), plus `npm audit fix` transitive patches (cross-spawn, websocket-driver, form-data, protobufjs, xmldom, brace-expansion, re2js...).
Remaining high, deliberately NOT upgraded (breaking, low real exposure):
- firebase (client) / @firebase/firestore / @grpc/grpc-js: DoS in gRPC *server-side* handling of malformed messages; browser SDK uses it only as a client. Fix needs a major downgrade path ("firebase@9.14") = not a fix. Revisit at the shared-data-model phase.
- @capacitor-firebase/authentication: reported via firebase above.
- sharp 0.34.5 (via next): libvips/libheif CVEs only reachable by image optimization of attacker-supplied HEIF/SVG; mitigated by next 15.5.29 and `remotePatterns` allowlist. Upgrade to 0.35.6 can be done as a follow-up with an `overrides` entry after a staging image test.
- postcss (via next, build-time only), tar (via @capacitor/cli, dev tooling only).
Moderate items are dev/transitive (google-gax chain etc.); firebase-admin 14 upgrade deferred (major).

## Rollback compatibility for imagePath-only items (task 5)
- Code rollback (Vercel instant rollback) after new items were created: old code reads `imageUrl`; new items have only `imagePath`, so on old code those items show **no image** (data intact, nothing lost; they reappear after re-deploy). Old code never crashes on missing imageUrl (checked: guarded render).
- Rules rollback: old Storage rules allow tokenized URLs; old items keep working. New items remain readable only via the server signer.
- Therefore: rollback is safe for data; its only effect is missing thumbnails for items created while the new code was live. Do NOT roll back after token rotation without understanding the next point.
- After rotation (step E): old tokenized URLs are dead by design; rolling code back would break *all* images on old code (it uses those URLs). Hence rotation only after >=7 days of stability, and is the one non-reversible step.
- Mitigation if a long rollback is ever needed pre-rotation: backfill is additive (adds imagePath, keeps imageUrl), so both code versions work.

## Environments (task 8)
- Only one Preview deployment exists (186 days old), protected by Vercel SSO (302 to vercel.com login); not reachable anonymously.
- Per the earlier audit the Preview/Development env vars in Vercel still carry Production NEXT_PUBLIC_FIREBASE_*, ANTHROPIC_API_KEY, ADMIN_SECRET. FIREBASE_SERVICE_ACCOUNT is Production-only, so Preview server code cannot write production data, but a Preview *client* would sign in to the production Auth. **Manual action (Shay)**: in Vercel > Settings > Environment Variables remove those three from Preview and Development, and add NEXT_PUBLIC_BLOCK_PROD_FIREBASE=1 to both. I did not change cloud settings.
- Code guard (server+client) already refuses production targets outside production once the flag is set.

## Order of operations
0. Pre: Vercel env cleanup above (no deploy needed). Billing alert on the Firebase/GCP project.
1. `git tag rules-pre-phase0 957c1dd`; backup: `ALLOW_PROD_FIREBASE=1 node scripts/backup-firestore.mjs ...` (read-only; approval needed).
2. Staging (if approved, see docs/phase0/STAGING.md): deploy branch + rules there, run docs/phase0/SMOKE_TESTS.md on Web/Android/iOS. Gate: all pass.
3. A. Merge + Vercel production deploy. B. `firebase deploy --only firestore:rules` (+indexes if changed). C. `firebase deploy --only storage`. After each: the Production smoke subset (signup, meal photo, feed, coach view, delete test account).
4. 24-72h monitoring (Vercel logs, Firebase rules denied counts).
5. D. `media-migrate backfill` dry-run -> review -> apply (separate approval).
6. E. `media-migrate rotate` (separate approval, irreversible, >=7 days after step 3).
7. F. `grandfather-uids` dry-run -> apply -> confirm with the 3 people -> `legacyEmailTrust=false`.
Emergency switches: `COACH_LINK_LEGACY=1`; `config/limits`; Vercel instant rollback; disable a capability before reopening a hole.

## Decisions pending from Shay
1. Staging: emulators-only vs a real staging project on Blaze (budget alert first). 2. Approve steps 0-3 (and separately D, E, F). 3. Confirm the user holding `role` is you. 4. Avatars and consent UI are deferred to the shared-data-model phase per your note (no material risk found: avatars are profile photos visible to wing-mates; private meal/post media is fully server-gated).
