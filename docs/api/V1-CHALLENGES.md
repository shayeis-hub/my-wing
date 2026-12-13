# Derech Keva API v1: community challenges (MVP)

Independent of Wingpact tracking: nothing here reads weight, mood, notes or other personal records. Server-only collections (no Firestore client rule, no rules/indexes deploy):
- `clubChallenges/{id}`: the challenge plus an aggregate `joinedCount` (admin sees only this number).
- `users/{uid}/challengeParticipation/{id}`: the member's PRIVATE record `{joinedAt, checkins[]}`. Deleted on leave and on account deletion (aggregate corrected in `finalizeAccountDeletion`).

Days are Asia/Jerusalem calendar days (`YYYY-MM-DD`); "today" is decided by the server.

## Admin (`withAdmin`)
| Route | Purpose |
|---|---|
| `GET/POST /admin/challenges` | list all / create draft |
| `GET/PUT /admin/challenges/{id}` | read / edit (`revision` required). After members joined, `startDate`, `endDate`, `dailyAction`, `targetDays` are locked (422 `locked_after_join`). Archived cannot be edited. |
| `POST /admin/challenges/{id}/status` `{action, revision}` | `publish` (draft), `unpublish` (published, 0 joined), `close` (published), `reopen` (closed), `archive` (draft or closed) |

Statuses: טיוטה, פורסם, סגור, ארכיון. Fields: title, description (required to publish), startDate, endDate, dailyAction, targetDays (default = full length, 1..length), access (חברים / חינם / רכישה נפרדת + price; purchase grant keyed by the challenge id), max length 366 days.

## Member (`withAuth`)
| Route | Purpose |
|---|---|
| `GET /challenges` | published challenges + closed/archived ones the caller joined; own progress only |
| `GET /challenges/{id}` | one challenge (404 for drafts, and for closed/archived the caller did not join) |
| `PUT /challenges/{id}/participation` `{joined}` | join (403 `not_entitled`, 409 `challenge_closed` / `challenge_ended`) or leave (deletes own progress; idempotent) |
| `PUT /challenges/{id}/checkins` `{done, date?}` | mark/unmark today or yesterday. 409 `already_checked_in`, 403 `not_joined` / `not_entitled`, 409 `challenge_closed` / `outside_challenge` / `not_started`, 422 `date_not_allowed` |

Member item: `joined`, `canJoin`, `canCheckin`, `entitled`, `phase` (upcoming/running/ended), `today`, and `progress {doneDays, todayDone, streak, completed, daysElapsed, daysLeft, checkins}` or `null`. No counts, no other members, no ranking.
