# ADR-0018: Delivery confirmation PIN

- **Status:** Accepted (session 25, T-DELIVERY-009)
- **Decision source:** D-025 (approved with modifications, session 10):
  - required before the pilot, for online-paid deliveries and for configurable higher-risk cash deliveries;
  - per-delivery code with expiry, attempt limit and single use, stored securely (hash), bound to the assignment and the customer, verified on the server, and **never shown to the courier**;
  - it confirms the handover only, and cash collection stays a separate verified operation;
  - an audited support fallback, with no courier bypass.

## Context

`docs/delivery-lifecycle.md` said the code is "generated at assignment" and the customer "sees it in their app (and it can be re-sent)". Taken together with "stored only as a hash", that cannot work as written. If only a hash is stored, the server cannot show the customer a code it generated earlier. Storing a reversible copy (encrypted, or recomputable from a server secret) would contradict the approved "hash" wording.

## Decision

1. **The code is issued when the customer asks for it.**
   - Assignment creates a `delivery_confirmations` row in state `PENDING`, with no code.
   - The customer app calls `POST /orders/:id/delivery-pin`. The server generates 4 digits, stores `HMAC-SHA-256(OTP_HMAC_SECRET, "delivery-pin:<confirmationId>:<code>")` and returns the code **in that response only**.
   - `GET /orders/:id/delivery-pin` returns the state, never the code.
   - "Re-send" means **re-issue**: a new code replaces the old one, which stops working at once.
   - The app keeps the code it was given in memory, by `confirmationId`. After a restart the customer asks again.
2. **Wrong codes are counted in their own transaction.**
   - `delivered` runs inside the idempotency transaction, so a count made there would roll back with the failed request, and the courier could guess without limit.
   - So `tryCourierPin` runs first, in a separate committed transaction, with the lock order order → delivery → confirmation. A wrong code raises `attempts`, and at `max_attempts` the row becomes `LOCKED`.
   - An attempt is counted only when the comparison is real:
     - by the courier holding the current assignment;
     - while the delivery is `EN_ROUTE`;
     - against an `ACTIVE`, unexpired code.
   - A released courier therefore cannot spend the next courier's attempts.
   - **A re-issue never resets attempts.** A trigger stops `attempts` and `issue_count` from ever going down.
3. **The handover is confirmed together with the cash.**
   - A correct code changes nothing in that first transaction.
   - The `delivered` transaction checks the code again, marks the row `CONFIRMED` (method `PIN`) and records the cash.
   - If the cash is refused, the code stays unused and the delivery stays `EN_ROUTE`.
4. **Support fallback.**
   - `POST /admin/deliveries/:id/handover-confirmation` (`deliveries.manage`) needs a reason saying how the customer was verified, and is audited.
   - It confirms the current assignment's handover with method `SUPPORT`.
   - The courier then records the cash with `delivered` without a code. Nothing lets the courier skip the code.
   - `GET /admin/deliveries/handover-pending` lists the handovers that are still waiting, locked ones first.
5. **When a PIN is required.**
   - This is decided once, when the delivery is created (`deliveries.pin_required`, fixed by a trigger, DC-004).
   - Online-paid deliveries always need one.
   - Cash deliveries need one when the cash to collect is at or above `delivery.pin_cash_threshold` (MARKET, money, **default none = off**).
   - Limits come from `delivery.pin` (`maxAttempts` 5, `validityMinutes` 120, both development values) and are copied onto the confirmation when it is created.
6. **Binding.**
   - There is one confirmation per assignment (unique), and at most one live confirmation per delivery (partial unique index).
   - The order's customer is copied onto the row, and only that account can issue the code.
   - A release or an incident resolution marks the live row `SUPERSEDED`.
   - `CONFIRMED` and `SUPERSEDED` rows are final (trigger).
   - The runtime role cannot delete rows.
7. **Where the code never appears:**
   - courier responses;
   - the idempotency store (the issue route is deliberately not idempotent-replayed);
   - outbox, notification or audit payloads;
   - logs (`*.pin` is redacted).

## Consequences

- With the defaults, nothing changes today: orders are cash-only, and no market has a threshold.
- To use the PIN, Operations sets a market threshold (0 means every cash delivery).
- After a restart, or on a second phone, the customer cannot see the old code and must get a new one. That is safe, because only the new code works and wrong attempts still count.
- A courier who meets a locked code calls support. Support verifies the customer and confirms the handover from the Deliveries page.
- **Open, recorded as development assumptions:**
  - "higher-risk cash" means "cash to collect at or above an amount";
  - 5 attempts and 120 minutes are not approved values.

  Both are dashboard settings (T-CONFIG-003).
- **Known edge:** if the answer to a wrong code is lost and the app retries with the same key, that code is counted twice. The app keeps a key only when it got no answer, and a lost answer to a refusal is rare. The cost is at most one extra attempt.
- **Support's confirmation reaches the courier at once** (added later in session 25): it writes `delivery.handover_confirmed` to the outbox, which becomes a `DELIVERY_HANDOVER_CONFIRMED` notification in the courier app (ADR-0015), and the courier app refetches its delivery on its own `notification.created`.
- **Not built:**
  - an admin order search to reach a delivery that is not yet on the way.
