# Staging environment (shared with the future portal)

Status: NOT created. Needs owner approval of cost (see below).

## What it is
A separate Firebase project (id to be chosen, e.g. `<name>-staging`; do not reuse any product name in the id) + a Vercel environment
(Preview or a dedicated "staging" branch deployment) wired ONLY to it. Production keys never exist there.

## Cost (verified against Firebase docs, 2026-12)
- Cloud Storage for Firebase requires the pay-as-you-go **Blaze** plan; no-cost quota still applies on Blaze (source: firebase.google.com/docs/projects/billing/firebase-pricing-plans).
  Staging therefore needs a Cloud Billing account (card). Expected spend with synthetic data: ~0 (inside the free tier), but billing is uncapped
  unless a **budget alert** is set (do this first: budget 5 USD with 50/100% alerts). Blaze may include a one-time trial credit if eligible.
- Auth + Firestore: within free quota for tests.
- Vercel: no additional cost for a Preview env.
- Alternative: emulators only (`npm run emulators`, `npm run test:rules`) = zero cost; real signed-URL and real device tests still need one real project.

## Setup checklist (after approval)
1. Create the Firebase project; enable Auth (email/password, Google, Apple optional), Firestore (same region as prod: me-west1), Storage.
2. Set a Cloud Billing budget + alerts BEFORE enabling Storage.
3. `firebase deploy --only firestore:rules,firestore:indexes,storage --project <staging>` (from this branch).
4. Create a service account for staging only; store as `FIREBASE_SERVICE_ACCOUNT` in Vercel **Preview** scope only.
5. Vercel Preview env: `NEXT_PUBLIC_FIREBASE_*` = staging web app config; `NEXT_PUBLIC_BLOCK_PROD_FIREBASE=1`; remove prod-valued vars from Preview/Development.
   Use separate staging values for ANTHROPIC_API_KEY (capped), RESEND (off), REVENUECAT (sandbox) or leave unset.
6. Add the preview domain to Firebase Auth authorized domains (staging project only).
7. Seed with synthetic users (script to be written when approved); never copy production data.
8. Keep Vercel Deployment Protection (SSO) ON for previews.

---
# STATUS: CREATED 2026-12-09

| Item | Value |
|---|---|
| Firebase project | `wingpact-staging-9d2` (number 689881140006), web app `1:689881140006:web:0eaeb6222414d691108fe7` |
| Region | Firestore + Storage `me-west1`; Auth email/password enabled (Google/Apple NOT enabled) |
| Billing | Blaze via the existing billing account used by my-wing; budget `wingpact-staging-5usd` = 18 ILS (~5 USD) per month, project-filtered, alerts at 50/80/100% to billing admins. Created BEFORE the Storage bucket. |
| Services deliberately off | AI (ANTHROPIC_API_KEY=disabled), e-mail (no Resend key), RevenueCat webhook (no secret = rejects), Google OAuth, push (VAPID disabled), crons (previews do not run crons) |
| Rules | `firestore.rules`, `storage.rules`, `firestore.indexes.json` from this branch deployed to staging ONLY (`--project wingpact-staging-9d2`) |
| Service account | key for `firebase-adminsdk-fbsvc@wingpact-staging-9d2` created; stored only in the scratchpad (not in git) and in the staging deployment env. Rotate/delete when no longer needed. |
| Vercel | Preview deployments are SSO-protected. Staging deployments are made with explicit overrides: `vercel deploy -b NEXT_PUBLIC_FIREBASE_*=<staging> -b NEXT_PUBLIC_BLOCK_PROD_FIREBASE=1 -e FIREBASE_SERVICE_ACCOUNT=<staging json> -e ANTHROPIC_API_KEY=disabled -e ADMIN_SECRET=<random>`. Overrides exist because the Vercel Preview scope still shares 12 variables with Production (see report). |
| Test data | users `owner|mate|stranger|coach|exmember@stg.test`, wing `stgwing1`, meals m1/m2 (synthetic). |

## Staging commands
- Deploy rules: `firebase deploy --only firestore:rules,firestore:indexes,storage --project wingpact-staging-9d2`
- Local run against staging: set the NEXT_PUBLIC_FIREBASE_* values above + FIREBASE_SERVICE_ACCOUNT (staging key), `npx next dev`.
- Native shells: `CAP_SERVER_URL=<staging url>/dashboard npx cap sync android|ios` (see NATIVE_STAGING.md).
