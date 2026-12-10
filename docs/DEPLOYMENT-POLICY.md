# Deployment policy (effective 2026-12-10)

Rule: nothing reaches Production, an app store, or Production Firebase config by itself. Every such deploy is a separate, explicit action taken only after the owner's approval for that specific change.

| Target | How it is deployed | Automatic? |
|---|---|---|
| Vercel Production (my-wing) | Manual: `vercel deploy --prod` or Promote in the Vercel dashboard, after approval | MUST be off (see docs in Downloads/derech-keva-review/VERCEL_MYWING_DISABLE_AUTODEPLOY.md; verify in project settings) |
| Vercel Preview | Any branch push builds a protected Preview that points at the STAGING Firebase project only | Yes (allowed; SSO protected) |
| Firebase rules / indexes, Production (`my-wing-46c77`) | Manual `firebase deploy --only firestore:rules|storage|firestore:indexes --project my-wing-46c77` | No. The local pre-push hook is notice-only. |
| Firebase staging (`wingpact-staging-9d2`) | Manual, free to use for tests | No |
| iOS TestFlight | `build-ios.yml`, `workflow_dispatch` only | No (push trigger removed) |
| Android | `build-android.yml` builds an AAB artifact on push to main; it never uploads to a store | Build only |
| CI (`ci.yml`) | Tests on push/PR; no secrets, no deploy | Yes (tests only) |
| Vercel cron (`vercel.json`) | Runs only against the Production deployment; changing a cron is a Production change | n/a |

Before any Production deploy: (1) show the exact diff, (2) back up the live artifact (live rules saved to a file, tag), (3) run the regression tests, (4) get explicit approval, (5) deploy, (6) run the post-deploy smoke tests, (7) prefer a forward fix that keeps privacy; restoring a version that reopens a privacy hole is a last resort.

Local hooks live in `.git/hooks` and are not versioned: keep `pre-push` notice-only.
