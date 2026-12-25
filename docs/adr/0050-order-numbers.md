# ADR-0050: Order numbers

- **Status:** Accepted (D-078), T-ORDER-015
- **Date:** 2026-12-25

## Context

The order reference people saw was made from the order id: the last six characters on receipts and screens, the first eight in notifications (nearly the same for orders placed close together, because the id is time-ordered). Nothing made either unique: by about 4,800 orders a repeat of six characters was as likely as not.

D-078 approves a unique order number. It must be digits, easy to read over the phone in Arabic and English, and must not show how many orders the platform takes.

## Decision

- **Eight digits, 10000000 to 99999999**, no leading zero, in `orders.order_number` (`integer`).
- **A sequence through a fixed scramble.** `next_order_number()` passes `nextval('order_number_seq')` through `order_number_of(bigint)`, a six-round Feistel permutation of the 90,000,000 values. It is one-to-one, so two sequence values never give the same number and there is no retry. Its key is a random value written into the function body when the migration runs: each database has its own and it is not in the repository.
- **The database assigns it.** The column default is `next_order_number()`, so every insert gets one in its own transaction. `orders_order_number_key` keeps it unique, `orders_order_number_check` keeps the range, and the `orders_guard` trigger already refuses changes to any column that is not listed as mutable.
- **Existing orders** get theirs when the migration adds the column (PostgreSQL evaluates the volatile default for each row), before anything reads it.
- **In the API** it is `orderNumber`, an 8-digit string without `#`. The receipt's `number` keeps its shape (`#48213907`). Clients add the `#` and never compute a reference from the id.
- **Other modules** read it through the ordering module's public contract (`OrderParties`). Notifications add it when they are read and when a push is built, so records stored before this change show it too.
- **Search.** Staff order search accepts the number with or without `#`, and Arabic-Indic or Persian digits. The older search by the end of the id still works.

The number is a reference. It is not a secret, never grants access (routes keep using the id, and every ownership check stays) and is not a tax invoice number (D-077).

## Alternatives

- **A plain sequence:** tells anyone with two orders how many were placed between them.
- **A random number with a retry:** a placement can collide, and retrying inside the placement transaction needs a savepoint.
- **Letters and digits:** harder to read over the phone across two languages.

## Consequences

- **Capacity:** 90,000,000 numbers. When the sequence ends, placing an order fails rather than repeating a number; widen the format well before that.
- Gaps in the sequence (rolled-back placements) are normal and invisible.
- **`order_number_of` must never be replaced** while orders exist: a different key or algorithm would hand out numbers already used, and the unique index would refuse those orders. A dump and restore keeps the function body, so it keeps the key.
- The scramble hides the order of numbers from customers and stores. It is not cryptography: someone who can read the database can read the key.
- Support search by number uses the unique index.
