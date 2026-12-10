# Personal tracking vs the commercial entitlement model (M4)

Principle (approved 2026-12-10): the data belongs to the user; entitlements decide which FEATURES run, never who owns or can reach their own history.

| Action | Needs entitlement? | Why / control |
|---|---|---|
| Create, edit, delete, list own meals / check-ins / weights / activity | NO | Ownership. Free, expired-trial, view-only and cancelled users keep full access to their own history (tested: "OWNERSHIP is independent of entitlements"). |
| Export / delete account | NO | Privacy right; deletion purges track* via recursiveDelete(users/{uid}). |
| AI analysis (meal photo, day summary), coach plans | YES, unchanged | Stay in the existing routes with `reserveUsage` quotas. `/api/v1` cannot reach AI or quota counters (static test: v1-no-bypass). Personal tracking therefore cannot be used to consume paid AI or to dodge a limit. |
| Reading the group feed | Decision pending (recommend: YES = `community` grant, once entitlements are activated) | Shadow mode today; the feed only shows what members chose to share. Gating it later does not touch anyone's own data. |
| Sharing own data to a wing | Consent only | Default off; revocation immediate (read-time projection). |

Abuse bound without entitlements (cost, not access): meals 120/h, weights 60/h, photo uploads 10/h, preferences 30/min; check-ins one document per local date; activity one per (date, source); strict field validation and size caps; occurredAt cannot be >1 day in the future.

Known gap carried from M2 (F-3): the LEGACY app does not enforce view-only on server writes either; M4 keeps writes open on purpose and bounds them by the rates above.
