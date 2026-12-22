# ADR-0042: Reviews of delivered orders

- **Status:** Accepted (T-REVIEW-001, 2026-12-22). Reversible engineering choices. The rule values are engineering defaults, not approved product decisions; the retention period of review data is open (D-023).
- **Builds on:** [ADR-0012](0012-business-policy-registry.md) (policies), [ADR-0005](0005-outbox-and-jobs.md) (outbox).

## Rule

A review **never** changes an order, payment, courier pay, ranking or dispatch (plan §8.11). The `reviews` module reads orders, deliveries and branches through their public contracts and writes only `reviews`, `review_revisions` and `store_rating_aggregates`.

## Decisions

1. **Who and when:** the order's customer, for a COMPLETED order with a DELIVERED delivery, within `windowDays` of completion, one review per order (unique in the database; writes about one order are serialized by an advisory lock). Another customer's order is `404 ORDER_NOT_FOUND`.
2. **Content:** store rating 1–5, courier rating 1–5 (optional, only when a courier delivered it), comment ≤ 1000 characters of plain text. Control characters other than the line feed, and bidirectional override characters, are refused.
3. **Editing:** `PUT` creates or edits. The edit deadline is stored on the review at creation (DC-004). Each edit writes the previous version to the append-only `review_revisions`; a database trigger refuses an edit that does not, one after the deadline, and one of a hidden review. There is no delete (triggers and REVOKE).
4. **Ratings:** `store_rating_aggregates` holds the integer sum and count of a branch's visible ratings, changed with atomic increments in the review's transaction. The average is computed with integers, one decimal, half up, and sent as a string. `pnpm --filter @dp/api reviews:rebuild-aggregates` recomputes all of them (review writes wait while it runs).
5. **Moderation:** staff hide or restore with a reason (3–500), audited (`review.hidden`, `review.restored`). A hidden review leaves the rating, the public list and the merchant list. Its author sees that it is hidden, not why, and can no longer edit it.
6. **Who sees what** (privacy defaults):

   | Audience | Sees |
   |---|---|
   | Public | Average and count, only from `minCountForAverage` reviews. With `publicComments` on: the newest 20 comments with their date — no stars, id, time or author — and only once the average shows |
   | Branch members with `reviews.view` (OWNER, MANAGER) | Order id, store rating, comment, times, and the branch's average. No customer, no courier rating, no hidden review |
   | Staff with `reviews.read` (SUPPORT, OPS_ADMIN, SUPER_ADMIN) | Everything, with courier rating and name (display name only) |
   | The customer | Their own review and what they may still do |

7. **Policy `reviews.rules`** (operations-managed; platform and market): `enabled` true, `windowDays` 14, `editWindowHours` 24 (0 = no edits), `publicComments` false, `minCountForAverage` 5. With `enabled` false no review is written or edited and no rating or comment is public; members and staff still read.
8. **Ports:** public browse (merchants) and the order view (ordering) get the rating and the "can review" flag through ports those modules define and `reviews` registers, so dependencies point from `reviews` outwards only.
9. **Event:** `review.submitted` `{reviewId, orderId, storeId}` on the first write. Nothing consumes it yet; no notification in this slice.

## Not in this slice

Review reports by the public or merchants, merchant replies, courier rating aggregates, deletion or anonymisation (needs the D-023 decision), and any rule against a merchant member or courier reviewing an order they are also party to.
