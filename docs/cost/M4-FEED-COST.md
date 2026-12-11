# M4 feed cost forecast (synthetic measurement, 2026-12-10)

Source: tests/api/v1-feed-cost.test.ts counts Firestore document reads per feed request on synthetic wings (all members have 12 meals, 8 check-ins, 1 activity doc).
Measured: 5 members worst 61 / none share 17; 20 members worst 241 / none 32; 30 members worst 361 / none 42.
Fitted model: reads per view = (n+12) + s*(11n-11), n = wing size, s = fraction of members who share (exact at the measured points).
Prices are NOT verified for me-west1: Google's page lists $0.03 per 100k reads for the default location group and $0.09 per 100k writes is the common standard-tier figure; the table shows $0.03 and a 2x sensitivity ($0.06) per 100k reads. Free tier: 50k reads/day per project.
Assumptions: wings of 30 (a 20-member wing is cheaper), a subscriber opens the feed V times/day, writes 4 documents/day (3 meals + 1 check-in). Non-feed reads (own lists, history) are not included; they are small (limit<=50 docs per call).

| subscribers | share rate | views/day | reads/day | reads/month | feed cost/month @0.03 | @0.06 | writes/month cost | total @0.03 |
|---|---|---|---|---|---|---|---|---|
| 100 | 30% | 3 | 41,310 | 1,239,300 | $0.37 | $0.74 | $0.01 | $0.38 |
| 100 | 30% | 10 | 137,700 | 4,131,000 | $1.24 | $2.48 | $0.01 | $1.25 |
| 100 | 100% | 3 | 108,300 | 3,249,000 | $0.97 | $1.95 | $0.01 | $0.99 |
| 100 | 100% | 10 | 361,000 | 10,830,000 | $3.25 | $6.50 | $0.01 | $3.26 |
| 1000 | 30% | 3 | 413,100 | 12,393,000 | $3.72 | $7.44 | $0.11 | $3.83 |
| 1000 | 30% | 10 | 1,377,000 | 41,310,000 | $12.39 | $24.79 | $0.11 | $12.50 |
| 1000 | 100% | 3 | 1,083,000 | 32,490,000 | $9.75 | $19.49 | $0.11 | $9.86 |
| 1000 | 100% | 10 | 3,610,000 | 108,300,000 | $32.49 | $64.98 | $0.11 | $32.60 |

20-member wing, 1000 subscribers, 100% sharing, 10 views/day: 72,300,000 reads/month = $21.69 @0.03.

Reading: the cost per view depends on wing size and the share rate, not on the total number of subscribers; subscribers only multiply the number of views. Worst realistic case (1000 subscribers, everyone shares, 10 views/day) is within tens of dollars per month; the free tier (50k reads/day) covers about 140 views/day of a full 30-member wing.
Levers (NOT implemented, by decision 2026-12-10): no feed cache for now, because consent revocation must take effect immediately. Allowed levers that keep immediacy: MEALS_PER_MEMBER=5 (already) and a smaller default page. A cache would need an invalidate-on-revoke design and an explicit decision.
Verification step still required: measure real billed reads on staging (Firebase usage dashboard) after synthetic traffic; to be done in staging with synthetic data later.
