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
