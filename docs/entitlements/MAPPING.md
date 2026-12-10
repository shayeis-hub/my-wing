# Entitlements mapping (M2, shadow mode only)

Status: DRAFT. The contract in `contracts/entitlements/v1` is NOT wired into any route. Activation needs separate approval.
Reference for "today": `lib/subscription.ts`, `lib/server/entitlements.ts`, the RevenueCat/iap-sync/book/coach/wing routes.

## Mapping table (existing right -> independent grant -> features)

| # | Existing right | Today's source of truth | Grant kind (sourceId) | Features | Ends |
|---|---|---|---|---|---|
| 1 | Lifetime / veterans | config/entitlements.grandfatheredUids, or 3 hard-coded e-mails (legacyEmailTrust) | grandfathered (`legacy:grandfathered:{uid}`) | wingpact_full | never |
| 2 | Store subscriber (Apple/Google via RevenueCat, iap-sync) | users.subscription.plan = premium | store_or_paid_subscription | wingpact_full | open; with cancelPending, at expiresAt (server only) |
| 3 | Legacy Paddle/PayPal/Stripe | same field; webhooks are retired/empty | same as 2 | wingpact_full | as 2 |
| 4 | Dietitian client | users.coachAccess.active (set by wing join / invite, cleared by remove-client) | coach_client (`legacy:coach_client:{coachId}`) | wingpact_full, coach_client | when flag cleared |
| 5 | Book self-redeemed | users.bookAccess.active | book_access | book_mode | never |
| 6 | Book usability before habit 1 | isTrialExpired: free until habit 1 installed, then locked unless premium | book_usability | wingpact_trial | when habit 1 installed |
| 7 | Book rider with paying sponsor | bookAccess.grantedBy + sponsorPaying (webhook keeps in sync) | book_rider (`legacy:book_rider:{sponsor}`) | wingpact_full, book_mode | sponsorPaying=false |
| 8 | 21-day personal trial | trialStartsAt or createdAt + TRIAL_DAYS | personal_trial | wingpact_trial | start + 21d |
| 9 | Dietitian business account | accountType=business + coach.active + expiresAt (free 30d, basic/extended/unlimited) | coach_business (`legacy:coach_business:{plan}`) | coach_tools | coach.expiresAt |
| 10 | Quotas (3/10 free, 15/30 premium, 3 summaries) | lib/server/limits.ts keyed by premium yes/no | not a grant; derived from wingpact_full | - | - |
| 11 | Community, courses, events (Derech Keva) | does not exist yet | community_subscription / purchase | community, course:*, event:* | per grant |

## Findings (existing behaviour, not changed)

- F-1: UID-only grandfathered users are premium on the server, but the client lock (`isTrialExpired`, AuthGuard/useTrialLock) checks the e-mail only. A UID-grandfathered user whose address is not in the list gets locked after 21 days. Needs fixing before the legacyEmailTrust flip (Phase 0 step F).
- F-2: Dietitian client access (`coachAccess.active`) is not tied to the coach's plan expiry or active flag. If a coach lapses, clients keep premium until the flag is cleared.
- F-3: Server premium ignores the 21-day trial: trial users get the free tier quotas; the trial affects only the client lock.
- F-4: An expired trial is "view only" on the client; server write routes do not enforce it (only quotas).
- F-5: Subscription without an expiry relies on the webhook for downgrade. cancelPending with an unparsable expiry is treated as expired on the server.
- F-6: RevenueCat TRANSFER downgrades the old uid and waits for a later event for the new one (a possible short gap).

## Proof of equivalence

`tests/api/entitlements-shadow.test.ts`:
- 15 named scenarios (one per right above) assert both legacy and new results.
- A differential test runs over more than 5,000 combinations of e-mail, plan, expiry formats, cancelPending, coachAccess, bookAccess, config, verification, trial start and habit-1 state, comparing `isPremium`/`isGrandfatheredServer`/`isTrialExpired` with the new model. Zero mismatches.
- The pure grandfather rule is checked against the real `isGrandfatheredServer`.
- Spec 08 cases covered: E-01..E-07, E-10, E-11, E-13 and boundary/invalid-input denial. Open: E-08, E-09, E-12, E-14..E-18 and ENT-01..04 need the grants store and API (M3/M6).

## Not done (needs approval)

Writing `entitlementSources/*`, snapshots, replacing any `isPremium` call, any Production change or backfill.
