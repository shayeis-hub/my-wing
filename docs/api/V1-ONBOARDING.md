# Derech Keva API v1: member onboarding journey (MVP)

Extends the existing sign-in, membership and profile flow (no parallel registration). Identity from the token, access from the membership grant. Server-only collections (no Firestore client rule, no rules/indexes deploy):
- `users/{uid}/clubProfile/main`: PRIVATE profile values (age 18-120, gender, goal, routine, support, region, groupPreference) and 6 step flags. Readable only by the owner via `GET /me/onboarding`.
- `clubOnboarding/{uid}`: admin-visible STATUS mirror only (display name, step flags, counts, timestamps). Never profile values.
Both are removed on account deletion. Nothing here reads weight, mood, notes or tracking data. No notifications, no automation.

Steps (same six parts as the portal): basics (age, gender), goals (goal), routine, support, region (region, groupPreference), sharing (no fields; default is share nothing, sharing toggles stay in `/me/preferences`).

| Route | Purpose |
|---|---|
| `GET /me/onboarding` | `entitled:false, status:"locked"` without an active membership. Otherwise `{status: not_started/in_progress/completed, doneCount, total, steps[], nextStep, profile (own), suggestions[]}` |
| `PUT /me/onboarding` `{step, values?}` | saves one step (only its own fields, unknown fields 400) and marks it done; repeat to update. Order is free. 403 `not_entitled` without membership |
| `PUT /me/onboarding` `{complete:true}` | finishes the journey even with missing steps (idempotent). Completing all six steps also completes it |
| `GET /admin/onboarding` | `{summary:{inProgress,completed}, items:[{uid, displayName, status, doneCount, steps[{id,done}], startedAt, completedAt}]}` |

`suggestions` (entitlement-checked): first the best content for the stated goal (keyword to topic, then kind order guide > article), then the next published session, then an open challenge. Each has `kind`, `id`, `title`, `reason`, `screen` (content / events / challenges).
