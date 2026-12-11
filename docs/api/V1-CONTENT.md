# /api/v1 content module (Derech Keva CMS + library) - Staging/Preview only

Not deployed to Production. No Firestore rules change (all collections below are server-only; no client rule matches them, so default deny applies).

## Data
| Path | Purpose | Who |
|---|---|---|
| `contentItems/{id}` | working copy: draft / published / archived, `revision`, `pendingChanges` | admin API only |
| `contentPublished/{id}` | snapshot taken at publish; the only content members can read | written by publish, read via API |
| `users/{uid}/courseProgress/{courseId}` | `{completed: lessonId[], lastLessonId, revision}` | owner via API only |
| `users/{uid}/clubMembership/main`, `users/{uid}/clubPurchases/{contentId}` | TEMPORARY stand-in grants (no billing yet) | admin API only |
| `contentAudit/{auto}` | who published/archived/granted what | server |

Account deletion already purges `users/{uid}/**` (`recursiveDelete`).

## Authorization (server decides, UI hiding is cosmetic)
- admin = `users/{uid}.role === "admin"` (field is Admin-SDK-only per firestore.rules).
- member read: `חינם` any signed-in user; `חברים` active membership grant (not revoked, not expired); `רכישה נפרדת` purchase grant. Admin reads all.
- Drafts, archived items, unpublished items and items the caller is not entitled to all answer **404** (no existence leak).
- Entitlements contract is still SHADOW; `canAccess()` in `lib/server/v1/content.ts` is the single switch point when it is activated (separate approval).

## Endpoints
Member: `GET /content`, `GET /content/{id}`, `GET /me/course-progress`, `GET|PUT /me/course-progress/{courseId}`.
Admin: `GET|POST /admin/content`, `GET|PUT /admin/content/{id}`, `POST /admin/content/{id}/status` (`publish|unpublish|archive`), `POST /admin/grants`.
Writes need the `revision` last read (409 on mismatch). Progress 409 returns `current` so a second device can merge and retry. Errors: `{code,message,requestId}`.
Validation (server, authoritative): title<=120, summary<=280, body<=20000, <=60 lessons, media URL http(s) only, minutes 0..600, unknown fields dropped, publish needs summary + body (course: a lesson).
