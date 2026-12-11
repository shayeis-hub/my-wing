# Personal tracking vs the commercial entitlement model (M4)

Principle (approved 2026-12-10): the data belongs to the user; entitlements decide which FEATURES run, never who owns or can reach their own history.

| Action | Needs entitlement? | Why / control |
|---|---|---|
| Create, edit, delete, list own meals / check-ins / weights / activity | NO | Ownership. Free, expired-trial, view-only and cancelled users keep full access to their own history (tested: "OWNERSHIP is independent of entitlements"). |
| Export / delete account | NO | Privacy right; deletion purges track* via recursiveDelete(users/{uid}). |
| AI analysis (meal photo, day summary), coach plans | YES, unchanged | Stay in the existing routes with `reserveUsage` quotas. `/api/v1` cannot reach AI or quota counters (static test: v1-no-bypass). Personal tracking therefore cannot be used to consume paid AI or to dodge a limit. |
| Reading the club wing feed (Derech Keva) | YES - decided 2026-12-10: conditioned on a matching entitlement, enforced server-side AFTER the entitlements mechanism is approved and activated | Not enforced today (shadow mode). Wingpact (Mabne Kanaf) and Derech Keva entitlements stay separate; existing entitlements from other sources (subscription, trial, grandfathering, book, coach plan) must not be reduced. Gating never touches anyone's own data. |
| Sharing own data to a wing | Consent only | Default off; revocation immediate (read-time projection). |

Abuse bound without entitlements (cost, not access): meals 120/h, weights 60/h, photo uploads 10/h, preferences 30/min; check-ins one document per local date; activity one per (date, source); strict field validation and size caps; occurredAt cannot be >1 day in the future.

Known gap carried from M2 (F-3): the LEGACY app does not enforce view-only on server writes either; M4 keeps writes open on purpose and bounds them by the rates above.

## Shared meal photos: revocation window (explicit limitation, 2026-12-10)
A photo URL already issued to a wing-mate stays valid for up to 5 minutes (PHOTO_URL_TTL_SECONDS = 300) after the owner revokes sharePhotos/shareMeals or leaves the wing. New requests get no URL immediately. This limit will be reviewed before photo sharing is switched on in a live system (options: shorter TTL, per-request proxy with a consent check, or object rotation on revoke).
