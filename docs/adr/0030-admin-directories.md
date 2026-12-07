# ADR-0030: Admin directories of couriers and customers

Status: accepted (engineering choice, reversible). Task: T-WEB-006.

## Decisions

- **Composition, not cross-module joins.** The courier directory lives in delivery, the customer directory in ordering. One owner pages its rows by id (UUIDv7, newest first) and the others narrow each batch through public queries (`common/pagination/keyset-scan.ts`). Work per request is bounded (20 batches of 200); a page can then be short while `nextCursor` is set.
- **Search indexes:** `pg_trgm` GIN indexes on `users.display_name`, `phone` and `email` (migration `directory_search_indexes`). The extension is trusted and ships with the PostgreSQL image.
- **Permissions (no role mapping change):** couriers need `deliveries.manage` and `courier_cash.read` (Operations, Support); customers need `users.read`, and a profile also `orders.read`.
- **Privacy:** lists mask phone and email and carry no address; profile views are audited; `?q=` is removed from request logs; the console posts searches to its BFF.
- **Definitions:** online = approved and available; "suspended" = the account (a courier's own suspension is the approval status); over the cash limit = exposure above the effective limit (never without a limit); a customer is in a market when they ordered there or saved an address bound to it.

## Consequences

- The blocked-customer set is computed from all customer-caused failures in the review window on every list request, and the cash filter reads exposure courier by courier. Both are fine at pilot volume; a stored read model would replace them at scale.
