# Online payment lifecycle: aggregate, Stripe, webhooks, refunds, reconciliation

> **Status: design of 2026-12-11; slices S1 to S7 built (S7 notes in §6.4).**
> - Decision record: [ADR-0036](adr/0036-payment-aggregate-and-lifecycle.md).
> - Approved inputs: D-003/D-003a, D-005, D-006, D-007, D-012, D-013, D-015, D-017b, D-018/D-018a (Stripe **test mode**), DC-001, DC-004.
> - New owner questions: D-028 to D-035 ([open decisions](open-decisions.md#still-open-owner-decisions)).
> - The posting matrix (section 8) is a development proposal. It is **not** accountant-approved and not for real money (D-013).
> - Production card payments stay disabled (D-018a).
>
> Related: [payments and settlements](payments-and-settlements.md), [order lifecycle](order-lifecycle.md), [ADR-0031](adr/0031-payment-provider-port.md), [ADR-0033](adr/0033-payment-provider-registry.md), [ADR-0034](adr/0034-accounting-chart-and-reports.md), [ADR-0035](adr/0035-order-revisions-and-amendments.md).

Tasks covered:

- T-PAYMENT-001: payment aggregate.
- T-PAYMENT-007: Stripe test-mode adapter.
- T-PAYMENT-003: webhook inbox.
- T-PAYMENT-004: refunds.
- T-PAYMENT-005: reconciliation.
- The T-ORDER-008 online follow-up.
- Ledger input for T-SETTLEMENT-002.

## 1. Concepts and ownership

| Concept | Table (owner: payments) | One row is |
|---|---|---|
| Obligation | `payments` (existing) | What the order owes by one method. Cash rows are unchanged. One row per (order, method) |
| Attempt | `payment_attempts` | One provider collection (a Stripe Checkout Session and its PaymentIntent), bound to one provider config and one idempotency key for life |
| Refund | `refunds` | One provider refund call, or one cash refund disbursement |
| Refund proposal | `refund_requests` | A manual (discretionary) refund awaiting a second person's approval |
| Inbox event | `payment_webhook_events` | One verified provider event |
| Reconciliation case | `payment_reconciliation_cases` | One uncertain or anomalous situation that needs provider evidence |
| History | `payment_transitions` | Append-only record of every state change of the five rows above |

**Module boundaries.**

- Ordering keeps calling `PaymentsService` (public), in the caller's transaction:
  - `createOnlineObligation`;
  - `onOrderClosed` (cancel, reject or expire consequences);
  - `onRevisionApproved`;
  - `recordOnlineCompletion`.
- Payments reaches ordering only through `OrderPaymentPort`. Payments defines it in `payments/application/order-payment.port.ts`, and ordering implements it in `ordering/application/order-payment.adapter.ts`, registered the way `OrderFulfilmentPort` is. Its methods:
  - `lockOrder(tx, orderId)` returns the status, version, market, currency, payment deadline and effective payable;
  - `markPaid(tx, orderId)` moves AWAITING_PAYMENT → PLACED;
  - `cancelForPayment(tx, orderId, reason)` handles `PAYMENT_FAILED` and `PAYMENT_EXPIRED`.
- There is no import cycle.
- Ledger is used through `LedgerService.post` and `reverse` in the same transaction.

**Global row-lock order** extends session 13: **order → delivery → courier → payment → attempt(s) by id → refund(s) by id → refund request → reconciliation case → inbox event**.

- Every payments path that changes an attempt or refund first reads it unlocked to find the order. It then calls `OrderPaymentPort.lockOrder`, then takes `SELECT … FOR UPDATE` on its own rows in this order, and re-reads before deciding.
- Reconciliation and inbox rows are claimed with a lease (`locked_until`, `lease_token`) in a short transaction first, and finished conditionally on the lease. A business transaction never waits on them.

## 2. State machines

Every transition is a conditional update (`WHERE id = :id AND status IN (:from) AND version = :v`) plus a `payment_transitions` row with these fields:

- subject type and id;
- from and to;
- actor type and id;
- source (`API`, `WEBHOOK`, `SYNC`, `RECONCILIATION`, `SYSTEM`, `ADMIN`);
- provider event id;
- reason code;
- request id;
- time.

Repeating a transition is a no-op, and stale observations are ignored (see 2.2 ranking).

### 2.1 Online obligation (`payments` where `method = 'ONLINE'`)

D-005 online states: `PENDING, REQUIRES_ACTION, AUTHORIZED, CAPTURED, FAILED, EXPIRED, VOIDED, UNKNOWN`. The obligation status **mirrors its live or primary attempt**. It is never set independently, except for closing states driven by the order.

| # | From | To | Trigger | Guard |
|---|---|---|---|---|
| O1 | – | `PENDING` | Online order created (same tx as order `AWAITING_PAYMENT`) | `payment.methods.card` on, a capable route exists, and the mode is snapshotted |
| O2 | `PENDING`, `UNKNOWN` | `REQUIRES_ACTION` | Live attempt → `REQUIRES_ACTION` | – |
| O3 | `PENDING`, `REQUIRES_ACTION`, `UNKNOWN` | `PENDING` | Live attempt → `PENDING` (provider processing), or a provider-confirmed end of the live attempt while the window is open (customer may start a new attempt) | – |
| O4 | `PENDING`, `REQUIRES_ACTION`, `UNKNOWN` | `UNKNOWN` | Live attempt → `UNKNOWN` | – |
| O5 | `PENDING`, `REQUIRES_ACTION`, `UNKNOWN` | `AUTHORIZED` | Primary authorization applied | **D-028 only** (mode `AUTHORIZE_THEN_CAPTURE_AT_ACCEPTANCE`) |
| O6 | `PENDING`, `REQUIRES_ACTION`, `UNKNOWN`, `AUTHORIZED` | `CAPTURED` | Primary capture applied (section 4.2) | Order `AWAITING_PAYMENT` (or `PLACED`/`ACCEPTED` for D-028 capture), amounts match |
| O7 | `PENDING`, `REQUIRES_ACTION`, `UNKNOWN` | `EXPIRED` | Payment deadline + grace passed (section 4.4) | Order cancelled `PAYMENT_EXPIRED` in the same tx |
| O8 | `PENDING`, `REQUIRES_ACTION` | `FAILED` | Attempt limit reached and last attempt provider-confirmed failed | Order cancelled `PAYMENT_FAILED` in the same tx |
| O9 | `PENDING`, `REQUIRES_ACTION`, `UNKNOWN`, `AUTHORIZED` | `VOIDED` | Order cancelled, rejected or expired before capture | Live attempt gets an expire or void job; **an `UNKNOWN` attempt stays `UNKNOWN`** and its case continues |

- `CAPTURED`, `EXPIRED`, `FAILED` and `VOIDED` are terminal for the obligation.
- Refunds never change the obligation state. The `PARTIALLY_REFUNDED`/`REFUNDED` badge is derived from refunds (D-005).
- After `EXPIRED`/`FAILED`/`VOIDED`, any capture is `UNAPPLIED` (section 4.2).

### 2.2 Attempt (`payment_attempts.status`)

| # | From | To | Trigger |
|---|---|---|---|
| A1 | – | `CREATED` | Committed before the provider call (`sequence` n, key `payment-attempt:<id>`) |
| A2 | `CREATED`, `UNKNOWN` | `REQUIRES_ACTION` | Provider returned a session (reference, URL, provider expiry stored) |
| A3 | `CREATED` | `UNKNOWN` | Create call timed out or failed ambiguously (case `ATTEMPT_CREATE_UNKNOWN`) |
| A4 | `CREATED` | `FAILED` | Provider definitively refused the create (validation, auth). No money possible |
| A5 | `REQUIRES_ACTION`, `UNKNOWN` | `PENDING` | Provider reports payment processing |
| A6 | `REQUIRES_ACTION`, `PENDING`, `UNKNOWN` | `AUTHORIZED` | Amount capturable reported (D-028 mode only) |
| A7 | `REQUIRES_ACTION`, `PENDING`, `UNKNOWN`, `AUTHORIZED` | `CAPTURED` | Provider reports succeeded (capture role decided by section 4.2) |
| A8 | `REQUIRES_ACTION`, `PENDING`, `UNKNOWN` | `EXPIRED` | Provider confirms the session expired with no payment |
| A9 | `PENDING`, `UNKNOWN` | `FAILED` | Provider confirms the payment ended unsuccessfully (PaymentIntent canceled or failed with no open session), or a four-eyes "not found at provider" resolution |
| A10 | `AUTHORIZED` | `VOIDED` | Provider confirms authorization cancelled (D-028) |
| A11 | any non-`CAPTURED` | `UNKNOWN` | A money-moving call (expire, void, capture) had an ambiguous outcome |
| A12 | `EXPIRED`, `FAILED`, `VOIDED` | `CAPTURED` (always `UNAPPLIED`) | Provider evidence of a capture after we recorded an end (anomaly; case `STATE_CONFLICT` + refund) |

- **Declines inside Checkout do not fail the attempt.** The customer can retry on the same hosted page. The decline code is stored in `last_failure_code` and the attempt stays `REQUIRES_ACTION`.
- **Ranking for out-of-order observations:** `CREATED`/`UNKNOWN` 0 < `REQUIRES_ACTION` 1 < `PENDING` 2 < `AUTHORIZED` 3 < terminal 4.
  - An observation whose rank is ≤ the current rank is recorded as `STALE` on the inbox event and changes nothing.
  - A second terminal observation that disagrees is not applied. A12 is the only exception, because captured money must be recorded.
  - Provider object timestamps are stored (`last_provider_event_at`) for evidence only. Ordering by rank does not depend on clocks.

### 2.3 Refund (`refunds.status`), the D-005 machine

| # | From | To | Trigger | Reserve effect (trigger) |
|---|---|---|---|---|
| R1 | – | `REQUESTED` | Automatic rule (section 6.1) or approved proposal (2.4) | `refund_reserved += amount` (CHECK `≤ captured`) |
| R2 | `REQUESTED` | `PROCESSING` | Refund job claims it and commits **before** calling the provider | – |
| R3 | `PROCESSING`, `UNKNOWN` | `SUCCEEDED` | Provider confirms succeeded (response, webhook, or reconciliation evidence); cash: disbursement **confirmed** by a second person (§6.4; recording it is R2) | `refunded += amount` |
| R4 | `REQUESTED`, `PROCESSING`, `UNKNOWN` | `FAILED` | Provider definitively refuses or reports failed; cash: disbursement cancelled before handover | `refund_reserved -= amount` |
| R5 | `PROCESSING` | `UNKNOWN` | Timeout or ambiguous outcome (case `REFUND_UNKNOWN`) | – (reserve kept) |
| R6 | `SUCCEEDED` | `FAILED` | **Proposed D-030 only.** Provider later reports that the refund failed | `refunded -= amount`, `refund_reserved -= amount`; reverse the disbursement posting |

- `SUCCEEDED` is never set from our own request, a client, or an admin. It is set only from a provider response or event naming the refund (`metadata.refund_id`) or from a recorded cash disbursement.
- Until D-030 is approved, a "refund failed after success" event opens the `REFUND_FAILED_AFTER_SUCCESS` case and changes no state.
- A `FAILED` refund keeps the ledger liability. The case `REFUND_FAILED` lets Finance propose a new refund (a new row with `supersedes_refund_id`) or a cash or bank disbursement (D-031). There is no wallet.
- **One liability per refund chain.** The liability (P4, P8a, P9, P10 or P11b) is posted once, by the first refund of a chain. A superseding refund, or a D-031 disbursement of a failed refund, posts **nothing** when it is created. It posts only the disbursement line (P5, or the cash/bank line in 6.4) when it succeeds. The same applies after a P7 reinstatement. Posting source: the chain's root refund id for the liability; each refund's own id for its disbursement.

### 2.4 Refund proposal (`refund_requests.status`)

| From | To | Actor | Guard |
|---|---|---|---|
| – | `PROPOSED` | `refunds.propose` + step-up | Reason code from the fixed list; amount ≤ current refundable (`captured − refund_reserved`); a capture exists |
| `PROPOSED` | `APPROVED` | `refunds.approve` + step-up, **user id ≠ proposer** (DB CHECK) | Under locks: still refundable; creates the `refunds` row (R1) in the same tx; otherwise `409 REFUND_LIMIT_EXCEEDED` |
| `PROPOSED` | `REJECTED` | `refunds.approve` + step-up, ≠ proposer | Note required |
| `PROPOSED` | `CANCELLED` | Proposer, or anyone with `refunds.approve` | – |
| `PROPOSED` | `CANCELLED` (`EXPIRED_PROPOSAL`) | System sweep | Older than `payments.refunds.proposalExpiryHours` |

Material fields (amount, attempt, reason) are immutable (trigger). A change means cancelling and proposing again (D-017b: a material change invalidates approval).

### 2.5 Inbox event (`payment_webhook_events.status`)

| From | To | Trigger |
|---|---|---|
| – | `RECEIVED` | Verified and stored by the HTTP endpoint; outbox `payment.webhook_received` in the same tx |
| `RECEIVED`, `DEFERRED`, `FAILED` | `PROCESSED` | Handler applied it, or found it a duplicate or stale (outcome code records which) |
| `RECEIVED`, `DEFERRED`, `FAILED` | `IGNORED` | Event type not handled (stored for evidence) |
| `RECEIVED`, `FAILED` | `DEFERRED` | Referenced attempt or refund not found yet (create response may still be in flight); retried with backoff |
| `RECEIVED`, `DEFERRED` | `FAILED` | Transient processing error; `attempts += 1`, `next_attempt_at` by backoff |
| `DEFERRED`, `FAILED` | `DEAD` | `attempts ≥ payments.webhooks.maxAttempts`; opens case `WEBHOOK_UNMATCHED` (escalated) |

### 2.6 Reconciliation case (`payment_reconciliation_cases.status`)

| From | To | Trigger |
|---|---|---|
| – | `OPEN` | Created by apply, refund, inbox or sweep code; `next_check_at` = now + first delay |
| `OPEN`, `ESCALATED` | `OPEN` | A check found no definitive answer: `check_count += 1`, `next_check_at` by backoff, evidence appended |
| `OPEN` | `ESCALATED` | `check_count ≥ escalateAfterChecks` or age ≥ `escalateAfterSeconds`; shows in the admin queue and raises an alert metric |
| `OPEN`, `ESCALATED` | `RESOLVED` | Definitive provider evidence applied through `applyProviderObservation` (auto, or an admin-triggered recheck); or informational cases closed by their own outcome (an unapplied capture's refund succeeded) |
| `ESCALATED` | `RESOLUTION_PROPOSED` | Admin proposes `PROVIDER_NOT_FOUND` (step-up; age and evidence guards, section 7.4) |
| `RESOLUTION_PROPOSED` | `RESOLVED` | Second admin approves (≠ proposer, step-up); applies A9 or R4 |
| `RESOLUTION_PROPOSED` | `ESCALATED` | Second admin rejects, or new provider evidence arrives |

## 3. Data model

Migrations follow AGENTS.md §5: `--create-only`, reviewed, hand-written SQL for the CHECKs, partial indexes and triggers below. Timestamps go after the latest on `main` at merge time. Every table gets `app_runtime` grants like its neighbours. History and inbox tables have UPDATE restricted as noted.

### 3.1 `payments` (S1, additive)

| Column | Type | Rule |
|---|---|---|
| `collection_mode` | text NULL | `CHECK ((method='CASH') = (collection_mode IS NULL))`; ONLINE: `IN ('CAPTURE_AT_CHECKOUT','AUTHORIZE_THEN_CAPTURE_AT_ACCEPTANCE')` |
| `payment_deadline` | timestamptz NULL | ONLINE only; equals `orders.payment_deadline` (written in the same tx) |
| `expiry_grace_seconds`, `max_attempts` | int NULL | ONLINE only; snapshots (DC-004) |
| `captured_minor` | bigint NOT NULL DEFAULT 0 | `CHECK (captured_minor BETWEEN 0 AND expected_minor)`; CASH: `= 0` |
| `primary_attempt_id` | uuid NULL FK → `payment_attempts` (deferrable) | Set once (trigger refuses a change from non-null) |
| `refund_reserved_minor`, `refunded_minor` | bigint NOT NULL DEFAULT 0 | **CASH refunds only** (S7): `0 ≤ refunded ≤ refund_reserved ≤ coalesce(collected_minor,0)`; ONLINE: both `= 0` (online counters live on attempts) |

- **Index:** `UNIQUE (order_id, method)`. Migration pre-check: fail loudly if duplicates exist.
- **CHECK** state set per method:
  - CASH ⇒ `status IN ('EXPECTED','COLLECTED','VOIDED','NOT_COLLECTED')`;
  - ONLINE ⇒ the online set.
- For ONLINE, `expected_minor` is the **frozen obligation amount**: the confirmed exact payable at order creation. Amendments never change it (ADR-0036 §2). The trigger `payments_online_amount_immutable` refuses UPDATE of `expected_minor` when `method='ONLINE'`. `reviseExpectedCash` already filters on CASH.

### 3.2 `payment_attempts` (S1)

| Column | Type | Rule |
|---|---|---|
| `id` | uuid v7 PK | |
| `payment_id`, `order_id`, `market_id` | uuid FK | Trigger: equal to the payment's; payment must be ONLINE |
| `sequence` | int | `UNIQUE (payment_id, sequence)`; `1 ≤ sequence ≤ payments.max_attempts` (trigger) |
| `currency` | char(3) | = payment currency (trigger) |
| `amount_minor` | bigint | `> 0`; = `payments.expected_minor` at insert (trigger) |
| `provider_config_id` | uuid FK → `payment_provider_configs` | Never changes (trigger) |
| `provider_key`, `provider_mode` | text | Copied from the config; `provider_mode IN ('SANDBOX','PRODUCTION')` |
| `provider_account_ref` | text NULL | Account the provider reported (Connect: `acct_…`) |
| `idempotency_key` | text UNIQUE | `= 'payment-attempt:' \|\| id` (CHECK) |
| `provider_session_ref` | text NULL | e.g. `cs_test_…`; `UNIQUE (provider_config_id, provider_session_ref)` |
| `provider_payment_ref` | text NULL | e.g. `pi_…`; `UNIQUE (provider_config_id, provider_payment_ref)` |
| `action_url` | text NULL | Hosted page URL. Never logged (redaction path added); cleared when terminal |
| `action_expires_at` | timestamptz NULL | Provider session expiry |
| `status` | enum `payment_attempt_status` | Section 2.2 |
| `capture_role` | text NULL | `IN ('PRIMARY','UNAPPLIED')`; `CHECK ((capture_role IS NOT NULL) = (status = 'CAPTURED'))` |
| `authorized_minor`, `captured_minor`, `refund_reserved_minor`, `refunded_minor` | bigint NOT NULL DEFAULT 0 | `CHECK (0 ≤ refunded_minor ≤ refund_reserved_minor ≤ captured_minor)`; `CHECK (capture_role IS DISTINCT FROM 'PRIMARY' OR (captured_minor ≤ amount_minor AND authorized_minor ≤ amount_minor))`; an UNAPPLIED capture records the real amount, whatever it is |
| `fee_minor`, `fee_currency` | bigint NULL, char(3) NULL | Set once from provider evidence; `fee_minor ≥ 0` |
| `fee_check_count`, `fee_followup_started_at`, `fee_next_check_at`, `fee_followup_ended_at` | int NOT NULL DEFAULT 0, timestamptz NULL | Follow-up reads for a fee the capture did not carry (4.7); CHECK `(fee_check_count = 0) = (fee_followup_started_at IS NULL)` |
| `last_failure_code`, `provider_status` | text NULL | Sanitized short codes only |
| `last_provider_event_at` | timestamptz NULL | Evidence |
| `version`, `created_at`, `updated_at` | | |

**Partial unique indexes (the duplicate-collection barrier):**

```sql
CREATE UNIQUE INDEX payment_attempts_one_live ON payment_attempts (payment_id)
  WHERE status IN ('CREATED','REQUIRES_ACTION','PENDING','AUTHORIZED','UNKNOWN');
CREATE UNIQUE INDEX payment_attempts_one_primary ON payment_attempts (payment_id)
  WHERE capture_role = 'PRIMARY';
```

Further triggers:

- `payment_attempts_guard` refuses a change to the identity and money-binding columns: `payment_id`, `amount_minor`, `currency`, `provider_config_id`, `idempotency_key`.
- It also refuses decreasing `captured_minor`/`authorized_minor`, and a status change not listed in 2.2.
- `payments.captured_minor` is set from the PRIMARY attempt in the same tx (service), and its CHECK caps it at the obligation.

### 3.3 `payment_transitions` (S1)

`id, subject_type ('PAYMENT','ATTEMPT','REFUND','REFUND_REQUEST','CASE'), subject_id, payment_id, from_status, to_status, actor_type, actor_id, source, provider_event_id NULL, reason_code, note NULL, request_id NULL, created_at`.

- Append-only: an immutability trigger, and UPDATE/DELETE revoked from `app_runtime`.
- Index `(payment_id, created_at)`.

### 3.4 `refunds` (S4)

| Column | Rule |
|---|---|
| `id` uuid v7; `payment_id`, `order_id`, `market_id`, `currency` | Trigger: equal to the attempt's (or the cash payment's) |
| `attempt_id` uuid NULL | `CHECK ((method='PROVIDER') = (attempt_id IS NOT NULL))`; the attempt must be `CAPTURED` |
| `method` | `IN ('PROVIDER','CASH')` |
| `amount_minor` | `> 0`; immutable |
| `status` | enum `refund_status` (`REQUESTED, PROCESSING, SUCCEEDED, FAILED, UNKNOWN`) |
| `origin` | `IN ('AUTOMATIC','MANUAL')`; `CHECK ((origin='MANUAL') = (refund_request_id IS NOT NULL))` |
| `reason_code` | Automatic: `ORDER_CANCELLED, ORDER_REJECTED, ORDER_EXPIRED, UNAPPLIED_CAPTURE, AMENDMENT_REDUCTION, STAFF_CANCELLATION, FULFILMENT_FAILED`; manual: section 6.2 list |
| `trigger_key` text NULL UNIQUE | Automatic de-duplication, e.g. `order-closed:<orderId>`, `unapplied:<attemptId>`, `revision:<revisionId>`. `CHECK ((origin='AUTOMATIC') = (trigger_key IS NOT NULL))` |
| `refund_request_id` uuid NULL UNIQUE FK | Manual only |
| `idempotency_key` UNIQUE | `= 'refund:' \|\| id` |
| `provider_config_id` | = the attempt's (trigger; never another provider) |
| `provider_refund_ref` | `UNIQUE (provider_config_id, provider_refund_ref)` |
| `supersedes_refund_id` uuid NULL FK | A retry after a confirmed FAILED; the superseded row must be FAILED |
| `failure_code`, `processing_started_at`, `settled_at`, `version`, timestamps | |

The trigger `refunds_counters` (AFTER INSERT OR UPDATE OF status) does three things:

1. It enforces the transition table in 2.3. The S4 migration **omits R6**, so the trigger refuses `SUCCEEDED → FAILED`. If D-030 is approved, a new migration replaces the trigger function to add the edge. There is no runtime switch.
2. It updates `payment_attempts` (or the cash `payments` row) as follows. The CHECKs then reject anything that would exceed captured or collected, with SQLSTATE `23514`, mapped to `409 REFUND_LIMIT_EXCEEDED`:
   - on insert, `refund_reserved_minor += amount`;
   - on → SUCCEEDED, `refunded_minor += amount`;
   - on → FAILED from a non-succeeded state, `refund_reserved_minor -= amount`;
   - on R6, both decrease.
3. It refuses changes to `amount_minor`, `attempt_id`, `currency`, `method` and `origin`.

It runs in the same statement as the refund change, so the invariant holds **without trusting service code**: the sum of non-failed refunds is ≤ captured, per attempt.

### 3.5 `refund_requests` (S4)

`id, payment_id, attempt_id, order_id, market_id, currency, amount_minor > 0, reason_code, note (required, ≤ 1000), status (PROPOSED, APPROVED, REJECTED, CANCELLED), proposed_by, proposed_at, decided_by NULL, decided_at NULL, decision_note NULL, refund_id NULL UNIQUE, version`.

- `CHECK (decided_by IS NULL OR decided_by <> proposed_by)`.
- `CHECK ((status='APPROVED') = (refund_id IS NOT NULL))`.
- Material fields immutable (trigger).

### 3.6 `payment_webhook_events` (S3)

| Column | Rule |
|---|---|
| `id` uuid v7; `provider_config_id` FK; `provider_key` | |
| `provider_event_id` | `UNIQUE (provider_config_id, provider_event_id)`: the de-duplication barrier |
| `event_type`, `livemode` bool, `provider_account_ref`, `provider_created_at` | `CHECK` livemode = (config mode = PRODUCTION) is enforced before insert. Mismatches are refused and never stored |
| `payload` jsonb | **Sanitized allow-list projection** (object ids, status, amounts, currency, metadata ids, failure codes). No names, emails, addresses, billing details or card fingerprints |
| `payload_sha256` | Hash of the raw body (evidence without keeping the raw body) |
| `status` | Section 2.5 |
| `attempts`, `next_attempt_at`, `locked_until`, `lease_token`, `processed_at`, `outcome_code`, `last_error` (sanitized), `related_attempt_id`, `related_refund_id`, `received_at` | |

- Index `(status, next_attempt_at)` for the sweep.
- Only the status and processing columns are updatable (trigger).
- Retention: the payload is nulled after the new policy `retention.payment_webhook_payloads` (D-023 pattern). The row is kept as long as financial records.

### 3.7 `payment_reconciliation_cases` (table ships in S1, because S1, S3 and S4 all open cases; the engine is S5)

`id, kind, subject_type ('ATTEMPT','REFUND','WEBHOOK_EVENT'), subject_id, payment_id, provider_config_id, status (OPEN, ESCALATED, RESOLUTION_PROPOSED, RESOLVED), resolution NULL, check_count, next_check_at, first_seen_at, escalated_at, locked_until, lease_token, evidence jsonb (array of sanitized snapshots, capped at 50 entries), proposed_by NULL, proposed_at NULL, resolved_by NULL, resolved_at NULL, resolution_evidence jsonb NULL, version`.

- **Kinds:**
  - `REFUND_PENDING_S4` (interim, S1 only; see section 10)
  - `ATTEMPT_CREATE_UNKNOWN`
  - `ATTEMPT_UNKNOWN`
  - `REFUND_UNKNOWN`
  - `UNAPPLIED_CAPTURE`
  - `AMOUNT_MISMATCH`
  - `STATE_CONFLICT`
  - `WEBHOOK_UNMATCHED`
  - `REFUND_FAILED`
  - `REFUND_FAILED_AFTER_SUCCESS`
  - `FEE_CURRENCY_MISMATCH`
  - `FEE_NOT_REPORTED` (4.7)
  - `PROVIDER_DISPUTE` (record only; disputes are D-034)
- **Resolutions:** `PROVIDER_CONFIRMED`, `PROVIDER_NOT_FOUND`, `REFUNDED`, `INFORMATIONAL_CLOSED`.
- **Constraints:**
  - partial `UNIQUE (kind, subject_type, subject_id) WHERE status <> 'RESOLVED'` (one open case per subject and kind);
  - `CHECK (resolved_by IS NULL OR proposed_by IS NULL OR resolved_by <> proposed_by)`;
  - `CHECK (status <> 'RESOLVED' OR resolution IS NOT NULL)`.

## 4. Collection flows

### 4.1 Checkout and session creation

1. **Quote.** `payment.methods` gains `card: z.boolean().optional()`; absent means off, so the strict schema still parses old revisions. `ONLINE` is quoted only when all of the following hold:
   - `card` is on for the market;
   - `ProviderRegistry.resolve({method:'CARD', capability:'initiate', …})` returns an adapter in the current mode;
   - the mode is `SANDBOX` unless `PAYMENTS_PRODUCTION_ENABLED`.

   Otherwise the quote fails with `PAYMENT_METHOD_UNAVAILABLE`. Online uses the exact payable (no cash rounding, D-003a).
2. **Place order** (`POST /orders`, existing Idempotency-Key), in one transaction:
   - order `AWAITING_PAYMENT` with `payment_deadline = now() + paymentWindowSeconds`;
   - reservations with `expires_at = payment_deadline`;
   - `createOnlineObligation` (O1, snapshots);
   - history.

   No acceptance deadline yet (D-006). No provider call. No D-021 cash checks.
3. **Start or resume payment** (`POST /orders/:id/payment/checkout-session`, `orders.own`, Idempotency-Key). It needs the order `AWAITING_PAYMENT` and before the deadline.
   - **Tx A:**
     1. Lock order → payment.
     2. If a live attempt is `REQUIRES_ACTION` with an unexpired session, return its URL (no new call).
     3. If it is `CREATED` or `UNKNOWN` from a failed create, reuse it (same key).
     4. If it is `PENDING`, return `409 PAYMENT_IN_PROGRESS`.
     5. Otherwise, if under `max_attempts` and no PRIMARY exists, resolve the route **for a new attempt only** and insert attempt n+1 `CREATED` (A1).
   - **Outside a tx:** `provider.initiate({attemptId, idempotencyKey, paymentId, marketId, money, returnUrls, expiresAt: payment_deadline, attemptCreatedAt})`. Everything sent must be the same on a replay; a time the adapter derives (Stripe's `expires_at`) counts from `attemptCreatedAt`, never from the clock. A definitive 4xx refusal is `DECLINED` (A4).
   - **Tx B:** lock again, then apply A2, A3 or A4, and record a transition.
   - **Response:** `{ redirectUrl, expiresAt, attemptId }`. The URL is the only sensitive datum, it is returned only to the order's customer, and it is not logged.
4. **Return page.** `GET /orders/:id/payment` returns the obligation and attempt status. It **never** accepts a success claim. If the attempt is non-terminal, it may append a rate-limited `payment.sync_requested` outbox event: a provider *read*, applied through the same function.

### 4.2 Applying a capture (the only place an order becomes PLACED after payment)

`applyProviderObservation(tx, attemptId, {kind:'CAPTURED', amountMinor, currency, providerRefs, metadata, livemode, account, fee?})`:

1. Read the attempt unlocked, then `OrderPaymentPort.lockOrder` → lock the payment → lock the attempt, and re-read.
2. **Identity checks:**
   - `metadata.attempt_id = attempt.id`;
   - `payment_id`, `order_id` and `market_id` equal ours;
   - `livemode` matches the config mode;
   - the account matches the configured account (when configured);
   - the currency equals `attempt.currency` (case-insensitive provider code);
   - the amount is converted with the adapter's verified exponent table (section 12).
3. Record the attempt capture: A7 or A12, `captured_minor = amount`, refs, fee if present, in the attempt's currency and only when the identity checks passed (4.7).
4. **PRIMARY** if all of the following hold:
   - the identity checks passed;
   - `amount == attempt.amount_minor`;
   - no PRIMARY exists;
   - the obligation is in `PENDING|REQUIRES_ACTION|UNKNOWN|AUTHORIZED`;
   - the order is `AWAITING_PAYMENT` (or `PLACED`..`READY` for a D-028 capture).

   Then, in the same tx:
   - `capture_role='PRIMARY'`;
   - `payments.captured_minor`, `primary_attempt_id`, status `CAPTURED` (O6);
   - `OrderPaymentPort.markPaid` (order → `PLACED`, acceptance deadline snapshotted from the database clock, reservation `expires_at` cleared, `order.placed`);
   - ledger P1 (+ P2 when the fee is known);
   - outbox `payment.captured`.
5. **Otherwise UNAPPLIED.** This covers a late capture after cancel or expiry, a second capture, or a mismatch. In the same tx:
   - `capture_role='UNAPPLIED'`;
   - ledger P10 (identified: identity checks passed) or P11a (unidentified or mismatched);
   - an automatic full refund of `captured_minor` with `trigger_key='unapplied:<attemptId>'`;
   - a case: `UNAPPLIED_CAPTURE`, `AMOUNT_MISMATCH` or `STATE_CONFLICT`.

   **The order is never touched.**
6. A capture event for an attempt id that does not exist (foreign metadata) is not applied. The inbox event goes `DEFERRED`, then `DEAD`, then `WEBHOOK_UNMATCHED` for Finance (no automatic refund of an unknown charge: it may not be ours).

### 4.3 Order closing consequences (`PaymentsService.onOrderClosed(tx, orderId, cause)`, called by ordering after it locked the order)

| Order event (D-007) | Obligation state | Payment consequence in the same tx | Async |
|---|---|---|---|
| Customer cancels `AWAITING_PAYMENT`; payment window passes | `PENDING`/`REQUIRES_ACTION`/`UNKNOWN` | O9 `VOIDED` (or O7 at the deadline); live attempt keeps its state | `payment.attempt_expire_requested`: provider expire (A8) or, for `UNKNOWN`, the case continues; a later capture → UNAPPLIED + refund |
| Customer cancels `PLACED`; merchant rejects; acceptance timeout | `CAPTURED` | Automatic full refund of `captured − refund_reserved` (`order-closed:<orderId>`); P4 | `refund.requested` |
| Same, D-028 mode | `AUTHORIZED` | O9; void requested | `payment.void_requested` (A10) |
| Staff cancellation after acceptance (ADR-0019) | `CAPTURED` | Automatic full refund of the remaining refundable amount (no customer fees in the MVP, D-007); P4 | `refund.requested` |
| `FULFILLMENT_FAILED` (D-009) | `CAPTURED` | **No automatic refund.** The compensation and refund decision is per incident: a manual proposal (D-032) | – |

`CancellationPaymentConsequence` gains `ONLINE_VOIDED`, `ONLINE_REFUND_REQUESTED` and `ONLINE_PENDING_RECONCILIATION`. S6 removes `ONLINE_CANCELLATION_UNSUPPORTED`.

**As built (S6).** Two rules keep a prepayment from being booked twice. A `FAILED` refund releases its reserve but keeps its liability (D-031), so (1) the closing refund is the smaller of `captured − refund_reserved` and `captured − booked PREPAYMENT root liabilities`, and (2) any new `PREPAYMENT` chain above the unbooked prepayment is refused (`409 REFUND_LIMIT_EXCEEDED`); only a superseding refund retries the failed amount. The amendment refund is `unbooked prepayment − new payable`, which equals the payable difference. Completion (P8b) is `OnlinePostingsService.postCompleted`; there is no separate `recordOnlineCompletion`. The customer status takes the least settled refund of the order (the latest one of each chain): `FAILED`, else pending, else `SUCCEEDED`.

### 4.4 Payment deadline

PostgreSQL holds the deadline. A BullMQ delayed job (in the existing `ORDER_DEADLINES_QUEUE` pattern) and the ~30 s sweep handle it:

1. **At `payment_deadline`:** if the live attempt is `REQUIRES_ACTION`, append `payment.attempt_expire_requested`. The external job calls the provider expire with key `expire:<attemptId>`.
   - Provider confirms expired → A8 → tx: O7 + `cancelForPayment(PAYMENT_EXPIRED)`.
   - Provider says complete or paid → the capture observation is applied normally (4.2). The order is still `AWAITING_PAYMENT`, so it becomes PLACED: the customer paid before we closed.
2. **At `payment_deadline + expiry_grace_seconds`:** if the order is still `AWAITING_PAYMENT`, then in one tx: O7, cancel (`PAYMENT_EXPIRED`), release reservations. A live `UNKNOWN`/`PENDING` attempt keeps its state and gets or keeps an `ATTEMPT_UNKNOWN` case. Any later capture → UNAPPLIED + refund.
3. Customer actions after the deadline get `409 PAYMENT_WINDOW_CLOSED` (conditional update with the deadline guard, D-006 rule 4).

### 4.5 Completion

The `OrderFulfilmentAdapter.complete` delivered tx calls `PaymentsService.recordOnlineCompletion(tx, orderId)`. It requires the obligation `CAPTURED` and posts P3 from the effective revision totals. It asserts that the order's open prepayment equals the effective payable. The open prepayment is computed per order, not read from the platform-wide `customer_prepayments` balance: the PRIMARY captured amount minus every refund liability already recognised against prepayments for this order (P4/P8a), **whatever that refund's status**. A revision refund still `PROCESSING` at delivery therefore passes. If they differ, it fails closed with `ONLINE_POSTING_UNSUPPORTED` (same pattern as `CASH_POSTING_UNSUPPORTED`).

### 4.6 Online amendments (S6, D-015 / ADR-0035)

- **`REMOVE_AND_CONTINUE` / approved amendment on a captured order:**
  - The revision trigger already refuses a payable above the confirmed one.
  - In the same tx as the revision, `onRevisionApproved(tx, orderId, revisionId, newPayable)` creates an automatic refund of `previousEffectivePayable − newPayable` against the PRIMARY attempt (`trigger_key='revision:<revisionId>'`) and posts P8a.
  - The obligation amount is unchanged.
  - A revision that would refund more than `captured − refund_reserved` cannot happen (payable never rises). It is still guarded by the trigger.
- **Cancel outcomes** (minimum not met, nothing remains, decline, `CANCEL_ORDER`) go through 4.3.
- **D-028 mode before capture:** the revision lowers the planned capture amount (`amount_to_capture`). No refund.
- `ONLINE_REVISION_UNSUPPORTED` is removed in S6. `ASK_ME` stays governed by D-027.

### 4.7 The processing fee of an applied capture (T-PAYMENT-007)

Provider events carry no fee, and a `CAPTURED` attempt is terminal. So a fee that did not come with the capture is taken from a later report of the **same** provider payment, and the worker asks for one.

**Late fee.** A captured observation for a `CAPTURED` attempt with the same `provider_payment_ref` stays a `DUPLICATE` for the capture: no status change, no `payment.captured`, no order change. If it carries a fee:

| Report | Effect, in the same tx and under the same locks |
|---|---|
| Identity checks (4.2 step 2) and amount (`= captured_minor`) pass, no fee recorded, fee in the attempt's currency | `fee_minor` recorded once, P2 posted when the capture is in the books, an open `FEE_NOT_REPORTED` case resolved. A fee of 0 is recorded and posts nothing |
| Any of those checks fails | Nothing recorded; `STATE_CONFLICT`, `ESCALATED` (`FEE_IDENTITY_MISMATCH`) |
| Another fee than the recorded one | Never overwritten; `STATE_CONFLICT`, `ESCALATED` (`FEE_DIFFERS`, with both amounts) |
| Fee in another currency | Nothing recorded; `FEE_CURRENCY_MISMATCH` once per attempt; the reads end |

A report without a payment reference records no fee. A different reference is still a second payment.

**Which captures get P2.** `PRIMARY` captures (P1), and unapplied captures booked by P10 (identified). The provider keeps its fee on those too. An unapplied capture booked by P11a gets no P2, and a foreign-currency capture stays unposted altogether (the refund backfill also leaves it to Finance). P2 does not depend on what happened since: it posts after completion (P3) or a full refund, which are unchanged.

**Follow-up read.** After a capture is applied without a fee by a provider whose capability `reportsFee` is true (Stripe; the fake provider only when a test sets it), outbox `payment.fee_followup_requested` asks for a read. A worker sweep covers everything else, including captures made before this rule: there is no separate backfill. It also posts P2 for unapplied captures whose fee was recorded earlier without it, with no provider read.

- The read happens with no transaction open, only through the adapter of the attempt's own provider with its stored credentials (also when the config is disabled). Never the route resolver. Its answer goes through `applyProviderObservation`. A timeout or unreadable answer changes nothing.
- One attempt is claimed at a time (`SKIP LOCKED`); the claim moves `fee_next_check_at` 300 s ahead as a lease. Later reads follow the `payments.reconciliation` backoff.
- Bounds (engineering constants in `payments/domain/capture-fee.ts`): 24 reads, or 3 days from the first follow-up read. Then one `FEE_NOT_REPORTED` case, `OPEN`, and no more automatic reads. A later report of the fee still books it and resolves the case; `recheck` on the case asks the provider now. Metric: `payments.reconciliation.fee_not_reported` (cases not resolved).

## 5. Webhooks

### 5.1 Endpoint

- **Route:** `POST /api/v1/payments/webhooks/:providerKey/:configId`. It is `@Public()`, marked `@ApiExcludeEndpoint` or documented as a provider-only operation, and excluded from the idempotency interceptor.
- **Raw body:** `NestFactory.create(AppModule, { rawBody: true })` in `api.bootstrap.ts`, then read `req.rawBody`. Only this route needs it.
- **Limits:**
  - body limit from `PAYMENT_WEBHOOK_MAX_BYTES` (env, default 256 KiB; verify the provider's maximum in S2);
  - per-IP rate limit (existing local limiter);
  - no authentication cookie or session.
- **Steps:**
  1. **Config:** load the config by id and require `provider_key` to match. Unknown → `404` (no detail). Disabled configs are **accepted** (DC-004).
  2. **Verify:** the provider's `WebhookEventAdapter.verify({rawBody, signatureHeader, secret, toleranceSeconds})`, registered in `WebhookVerifierRegistry`. Tolerance comes from `payments.webhooks.toleranceSeconds`, bounded 60–600 (it can never be turned off). Invalid → `400`. A metric and a sanitized warn log record the config id and reason class, never the header or body.
  3. **Environment:** `livemode` must match the config mode. A `testModeOnly` adapter (Stripe) also refuses every PRODUCTION config. In a non-production deployment a PRODUCTION config cannot exist (ADR-0033 plus the env flag). A mismatch → `400` and a metric.
  4. **Account:** if the config has `expectedAccountRef`, the event's account must equal it.
  5. **Persist** in one tx: `INSERT … ON CONFLICT (provider_config_id, provider_event_id) DO NOTHING`. On insert, also append outbox `payment.webhook_received` (aggregate `payment_webhook_event`).
  6. **Respond** `200 {received:true}` for new and duplicate events alike. Return `5xx` only when persistence failed, so the provider retries.

### 5.2 Processing (worker)

The transactional handler is `payments.webhook-apply` (consumer name, `processed_messages` marker):

1. Claim the event row conditionally (`status IN ('RECEIVED','DEFERRED','FAILED')`). If another worker holds a lease, stop and let the sweep re-enqueue.
2. Map the event type to an observation through the adapter's pure `toObservation(event)`. Unmapped types → `IGNORED`.
3. Find the attempt or refund by `metadata.attempt_id`/`metadata.refund_id`, falling back to provider refs. Not found → `DEFERRED` with backoff.
4. Call `applyProviderObservation` in this same tx. The result is `APPLIED`, `DUPLICATE`, `STALE` or `ANOMALY` (case opened), and that becomes `PROCESSED` with `outcome_code`.
5. The handler never calls the provider. A needed read is a case, which the external reconciliation job performs.

An outbox redelivery after commit is a no-op twice over: the `processed_messages` marker, and the event row already `PROCESSED`.

### 5.3 Sweep: persisted but not processed

`PaymentWebhookSweeper` runs every `payments.webhooks.sweepSeconds` (default 60), never overlapping. It selects:

- `RECEIVED` older than `unqueuedAfterSeconds` (default 120);
- `DEFERRED`/`FAILED` with `next_attempt_at ≤ now()`;

with `SKIP LOCKED`, and appends a fresh outbox `payment.webhook_received` for each. The outbox relay's own lost-job redispatch (ADR-0008) remains the first line of defence. This sweep covers a manually re-queued or poisoned message.

## 6. Refunds

### 6.1 Automatic (deterministic, approved by D-007 / D-015 / D-005)

| Cause | Amount | Trigger key |
|---|---|---|
| Customer cancels `PLACED`, merchant rejects, acceptance timeout | Remaining refundable on the PRIMARY attempt | `order-closed:<orderId>` |
| Staff cancellation before pickup (ADR-0019) | Remaining refundable | `order-closed:<orderId>` |
| UNAPPLIED capture (late, duplicate, mismatch) | That attempt's `captured_minor` | `unapplied:<attemptId>` |
| Approved revision lowering the payable | Previous effective payable − new payable | `revision:<revisionId>` |

The refund row is created in the cause's transaction, which also posts the liability (P4/P8a/P10/P11b). The provider call runs from outbox `refund.requested` (external handler `payments.refund-execute`):

1. **Tx 1:** lock order → payment → attempt → refund. If `REQUESTED`, move to `PROCESSING` (R2) and commit. If already `PROCESSING`, this is a redelivery: go to step 2 with the same key (never once a provider reference is stored).
   - **A `REQUESTED` refund created at least `idempotencyReplayWindowSeconds` ago is looked up first** ([ADR-0043](adr/0043-outgoing-money-hold.md)): Tx 1 changes nothing, `refundStatus` is asked outside a transaction. Held by the provider (`SUCCEEDED`, `PENDING`, `FAILED` with a reference): R2 with reason `FOUND_AT_PROVIDER` and the outcome applied, no call. `NOT_FOUND`: Tx 1 again, then the call. Anything else: it stays `REQUESTED` and the sweep retries.
2. **Call** `provider.refund({refundId, idempotencyKey:'refund:<id>', providerPaymentRef, money, metadata:{refund_id, attempt_id, order_id, market_id}})`.
3. **Tx 2:** apply the outcome.
   - `SUCCEEDED` → R3 + P5.
   - Provider `pending` → stay `PROCESSING` and wait for the webhook. A case `REFUND_UNKNOWN` is opened only if no confirmation arrives within `payments.reconciliation.refundPendingSeconds`.
   - Definitive refusal → R4 + case `REFUND_FAILED`.
   - Timeout or ambiguous → R5 + case `REFUND_UNKNOWN`.

**Hold on outgoing money ([ADR-0043](adr/0043-outgoing-money-hold.md)).** Tx 1 asks the gate before it prepares a call. While held, a `REQUESTED` refund stays `REQUESTED` (the sweep queues it after the release), and a `PROCESSING` one is not called again but still ages to `UNKNOWN`. Payments from customers are never held.

The refund always goes to the attempt's own provider config, even if that config is now disabled (DC-004). A refund is never routed elsewhere.

### 6.2 Manual (discretionary, four eyes)

- **Routes:**
  - `POST /admin/orders/:id/refund-requests` (`refunds.propose`, step-up, Idempotency-Key): `{attemptId?, amountMinor (string), reasonCode, note}`.
  - `POST /admin/refund-requests/:id/approve|reject|cancel` (`refunds.approve`, step-up, Idempotency-Key, `expectedVersion`).
  - `GET /admin/refund-requests?status=`.
- **Reason codes** (fixed list, UX and reporting categories, not policy):
  - `ITEM_MISSING`
  - `ITEM_DAMAGED`
  - `WRONG_ITEM`
  - `QUALITY_COMPLAINT`
  - `LATE_DELIVERY`
  - `FULFILMENT_FAILED`
  - `DUPLICATE_CHARGE_REVIEW`
  - `GOODWILL`
  - `OTHER`
- **Allowed** on orders that are `COMPLETED` or terminal with a PRIMARY capture. Before completion, use cancellation instead (`409 USE_CANCELLATION`).
- **Approval:** the approver ≠ proposer by user id (service + DB CHECK). Approval creates the refund (R1) and posts P9 (after completion) or P4 (before). **Exception:** a proposal that supersedes a failed refund (`supersedes_refund_id`) posts no liability, because the chain already has one (2.3). Everything is audited (`audit_log`) with actor, amounts and reason, and no provider secrets.
- **Who bears a post-completion refund** (merchant vs platform, commission reversal) is **D-032**. Until it is decided, P9 uses the full allocation reversal of the refunded lines, and amounts not traceable to lines go to an approval-time choice of `expense_merchant_compensation`/merchant-funded. Finance must pick one; no default.

### 6.3 Limits and concurrency

- The DB trigger and CHECKs (3.4) are the hard barrier. Services also lock the attempt `FOR UPDATE` before computing "refundable", so users get a clean `409 REFUND_LIMIT_EXCEEDED` instead of a constraint error.
- The provider itself refuses refunds above the charge. That is a third line, never relied on.

### 6.4 Cash refunds (S7, D-012)

Cash refunds cover an overpayment kept by the courier, or a failed provider refund settled in cash per D-031.

- A `refunds` row with `method='CASH'` is the **liability** (R1, Dr suspense or prepayments / Cr `refunds_payable`).
- Disbursement is a separate `refund_disbursements` row: `refund_id UNIQUE`, channel (`CASH_HANDOVER`, `BANK_TRANSFER`), `recorded_by`, `confirmed_by ≠ recorded_by`, evidence file id (private storage), amount = refund amount.
- Only a confirmed disbursement moves the refund to `SUCCEEDED` and posts Dr `refunds_payable` / Cr `platform_cash` or `bank_clearing`.

**As built (S7, migration `20270104100000_cash_refund_disbursements`).**

- **Only source:** the overpayment a courier kept (`collection_outcome = 'OVER'`), manual, with four eyes, through `refund_requests` (`method='CASH'`, reason `CASH_OVERPAYMENT_KEPT`, no attempt, no allocation). It is not automatic. Proposing and approving require all of:
  - the delivery posting exists (the overpayment is in `cash_overpayment_suspense`);
  - the courier's handovers cover this collection, oldest cash first;
  - the amount is at most `collected − expected − every root cash refund of the payment` (failed ones included: they keep their liability).
- **States:** recording a disbursement moves the refund `REQUESTED → PROCESSING`; confirming it, `SUCCEEDED`; rejecting it, `FAILED` (R4: reserve released, liability kept in `refunds_payable`). A new cash proposal with `supersedesRefundId` retries a failed cash refund, posting no second liability. No reconciliation case is opened: the queue is for provider evidence, and failed cash refunds are listed by `GET /admin/cash-refunds?status=FAILED`.
- **Four eyes:** the confirmer or rejecter is never the recorder; the approver is never the proposer. Approver and recorder may be the same person.
- **Amounts (D-043):** `amount_minor` equals the refund; `paid_minor = amount_minor + rounding_minor`. A handover is rounded up to `markets.cash_rounding_minor` (snapshotted); the difference is debited to `cash_rounding_result`. A bank transfer is exact. Counters move by the refund amount.
- **Item claims (T-PAYMENT-009):** an approved claim is the second source of cash refunds (reason `ITEM_CLAIM`, `refund_requests.item_claim_id`), created already approved by the claim's second person, and paid through the same disbursement. Never more than the customer paid for the items after discounts (plus the delivery fee when the whole order is claimed) minus what claims already give back. Where the market uses the office cash records (settlement-lifecycle §13), a cash handover is confirmed only if the office holds that much (`OFFICE_CASH_INSUFFICIENT`; the refund stays waiting); an approved, unpaid claim counts as money owed in the company transfer limit.
- **Database barriers:** the triggers require the matching disbursement state for every cash refund transition, the overpayment limit under a lock on the payment row, the recorder's own finished private evidence, and a superseding cash refund only of a failed **cash** refund.
- **D-031 (open):** repaying a failed provider refund in cash is refused with `409 CASH_REFUND_FOR_FAILED_PROVIDER_REFUND_NOT_APPROVED` and by the trigger. **D-032 (open):** no refund of goods on a completed cash order.
- **Not built:** the `cash_discrepancies` `OVERPAYMENT_KEPT` row stays `OPEN` (its resolutions cover shortages only); no customer-supplied bank details (the evidence file carries the proof).

## 7. Reconciliation

### 7.1 Opening cases

| Situation | Kind | Opened by |
|---|---|---|
| Session create timed out | `ATTEMPT_CREATE_UNKNOWN` | 4.1 Tx B |
| Expire, void or capture call ambiguous; attempt `PENDING` too long (`attemptPendingSeconds`) | `ATTEMPT_UNKNOWN` | Job; sweep |
| Refund call ambiguous; `PROCESSING` too long | `REFUND_UNKNOWN` | 6.1; sweep |
| UNAPPLIED capture | `UNAPPLIED_CAPTURE` (informational; resolves when its refund succeeds) | 4.2 |
| Amount, currency, market or metadata mismatch | `AMOUNT_MISMATCH` | 4.2 |
| Disagreeing terminal observations | `STATE_CONFLICT` | apply |
| Dead webhook | `WEBHOOK_UNMATCHED` | 5.2 |
| Refund definitively failed | `REFUND_FAILED` | 6.1 |
| Refund failed after success | `REFUND_FAILED_AFTER_SUCCESS` | apply (D-030) |
| Fee in another currency | `FEE_CURRENCY_MISMATCH` | apply |
| A later fee report that fails an identity check, or differs from the recorded fee | `STATE_CONFLICT` | apply (4.7) |
| No fee reported within the follow-up bounds | `FEE_NOT_REPORTED` | capture fee follow-up (4.7) |
| Dispute or chargeback event | `PROVIDER_DISPUTE` (record only, D-034) | inbox |

### 7.2 Checking (worker `PaymentReconciliationJob`, external)

The job runs every `payments.reconciliation.sweepSeconds` (default 30). It claims due cases (`next_check_at ≤ now()`, `status IN ('OPEN','ESCALATED')`) with `SKIP LOCKED` and a lease, in batches. For each case:

1. Query the **original** provider config of the subject. Never the route resolver.
   - **Attempt with a session or payment ref:** `status({sessionRef | paymentRef})`.
   - **Attempt without a ref** (`ATTEMPT_CREATE_UNKNOWN`):
     1. Replay `initiate` with the **same** idempotency key, only while `now − attempt.created_at < idempotencyReplayWindowSeconds`. Creating a session moves no money. The default must be below the provider's documented key retention (section 12).
     2. After the window, look up by metadata (`attempt_id`) through the adapter's `findByMetadata`.
   - **Refund:** retrieve by `provider_refund_ref`. Without one, list the refunds of the attempt's payment ref and match `metadata.refund_id`. **A refund create is never replayed after the window.** Inside the window, only the same key may be replayed.
2. Definitive evidence → one tx with `applyProviderObservation` → case `RESOLVED (PROVIDER_CONFIRMED)` + `resolution_evidence` (sanitized snapshot: object id, status, amount, currency, created, livemode).
3. Not definitive (`not found`, provider error, still processing):
   - append evidence;
   - `check_count += 1`;
   - `next_check_at = now + min(maxDelaySeconds, firstDelaySeconds × multiplier^(check_count−1))`, with ±10 % jitter;
   - escalate per thresholds.
4. Escalation raises the Prometheus gauge `payments_reconciliation_escalated` and an alert rule (see the observability doc). D-033 sets the thresholds.

### 7.3 Admin queue

- **Routes:** `GET /admin/payment-cases?status&kind&market`, `GET /admin/payment-cases/:id`.
- **Read access:** `payments.read`. The view shows sanitized evidence, the subject, the order and the money counters.
- `POST /admin/payment-cases/:id/recheck` (`payments.reconcile`, step-up, rate-limited) runs step 1 now. The outcome is applied **only from the provider's answer**. For `FEE_NOT_REPORTED` (which the job never checks) it reads the attempt's status for the fee (4.7).

### 7.4 "Not found at provider" (the only manual terminal resolution)

`POST /admin/payment-cases/:id/propose-resolution {resolution:'PROVIDER_NOT_FOUND', note}` (`payments.reconcile`, step-up) is allowed only when all of the following hold:

- the case is `ESCALATED`;
- `now − first_seen_at ≥ providerNotFoundMinAgeSeconds` (default 48 h);
- the last `notFoundConfirmations` (default 3) checks, at least 1 h apart, each returned not-found;
- a fresh check right now returns not-found.

A different user approves with `…/approve-resolution` (step-up). The approval tx applies A9 (attempt → `FAILED`, `PROVIDER_NOT_FOUND`) or R4 (refund → `FAILED`, the liability stays, which opens `REFUND_FAILED`), and audits it.

There is **no route** to resolve as captured or succeeded. Those arrive only from provider evidence. If the provider later shows the object after all, it is applied by the normal rules: an UNAPPLIED capture is refunded, and a refund becomes SUCCEEDED (from FAILED this needs D-030; until then it is a case).

## 8. Ledger posting matrix (online flows)

> **Development proposal. Not reviewed by a qualified accountant; not for real money (D-012/D-013).** It uses the ADR-0034 codes plus one proposed new code, `unapplied_provider_receipts` (liability, Cr normal, owner P). Every posting:
> - is in one market and currency;
> - uses positive amounts;
> - is written in the same tx as the state change;
> - is idempotent through `(source_type, source_id, kind)`.
>
> Corrections use `reverse()`.

**Example:** the §4 order of [payments-and-settlements](payments-and-settlements.md#4-posting-rules-and-worked-examples). Market ADEN, YER, exponent 2. Illustrative values: E = 309950 (online uses the exact payable, no cash rounding), B = 244950, C = 36743, Dp = 15000, F = 80000, merchant share B − C = 208207. Provider fee φ = 9300, an illustrative value, not a Stripe price. Every row below was checked by script: Σ debit = Σ credit.

| # | Event (when) | Kind / source | Debit | Credit | Check |
|---|---|---|---|---|---|
| P1 | PRIMARY capture applied (4.2) | `online.captured` / `payment_attempt` | `payment_provider_clearing` 309950 | `customer_prepayments` 309950 | 309950 = 309950 |
| P2 | Fee confirmed, same currency as the attempt (capture tx or a later fee observation; `PRIMARY` captures and P10 captures, 4.7) | `online.provider_fee` / `payment_attempt` | `expense_processing_fees` 9300 | `payment_provider_clearing` 9300 | 9300 = 9300 |
| P3 | Order completed (delivered tx) | `online.order_completed` / `payment` | `customer_prepayments` 309950; `expense_platform_discount` 15000 | `merchant_payable` 208207; `revenue_commission` 36743; `revenue_delivery_fee` 80000 | 324950 = 324950 |
| P4 | Full refund liability before completion (cancel, reject, expiry, staff cancel) | `refund.liability` / `refund` | `customer_prepayments` 309950 | `refunds_payable` 309950 | 309950 = 309950 |
| P5 | Refund SUCCEEDED (provider confirmed) | `refund.disbursed` / `refund` | `refunds_payable` 309950 | `payment_provider_clearing` 309950 | 309950 = 309950 |
| P6 | Refund FAILED (definitive) | – | – | – | No posting; the liability stays in `refunds_payable` until a superseding refund or cash/bank disbursement (D-031). That successor posts **no new liability**, only its own disbursement (P5 or the cash/bank line) on success |
| P7 | Refund failed after success (**D-030**) | `reverse(P5)` (`reverses_id`) | `payment_provider_clearing` 309950 | `refunds_payable` 309950 | 309950 = 309950; the liability is reinstated |
| P8a | Amendment removes line L2 before completion; refund 108466 = 124975 − 9434 − 7075 | `refund.liability` / `refund` | `customer_prepayments` 108466 | `refunds_payable` 108466 | 108466 = 108466 |
| P8b | Completion after that revision (revised totals: B′ 129409, C′ 19412, Dp′ 7925, E′ 201484) | `online.order_completed` / `payment` | `customer_prepayments` 201484; `expense_platform_discount` 7925 | `merchant_payable` 109997; `revenue_commission` 19412; `revenue_delivery_fee` 80000 | 209409 = 209409; prepayments 309950 − 108466 − 201484 = 0 |
| P9 | Manual partial refund of L2 **after** completion (approved) | `refund.liability` / `refund` | `merchant_payable` 98210; `revenue_commission` 17331 | `expense_platform_discount` 7075; `refunds_payable` 108466 | 115541 = 115541 (same as the existing §4.3 proposal; who bears it is D-032) |
| P10 | UNAPPLIED capture, identified (late capture after cancellation, duplicate attempt) + automatic full refund | `online.unapplied_capture` / `payment_attempt` | `payment_provider_clearing` 309950 | `refunds_payable` 309950 | 309950 = 309950; then P5 on success. No revenue, no prepayment, order untouched |
| P11a | UNAPPLIED capture, unidentified or mismatched | `online.unapplied_receipt` / `payment_attempt` | `payment_provider_clearing` 309950 | `unapplied_provider_receipts` 309950 | 309950 = 309950 |
| P11b | P11a resolved by its refund (automatic for a known attempt) | `refund.liability` / `refund` | `unapplied_provider_receipts` 309950 | `refunds_payable` 309950 | 309950 = 309950; then P5 |
| P12 | Provider pays out to the bank (settlement of the clearing account, net of fee) | `provider.payout_settled` / `provider_payout` (T-SETTLEMENT) | `bank_clearing` 300650 | `payment_provider_clearing` 300650 | 300650 = 300650; clearing 309950 − 9300 − 300650 = 0 |
| – | Authorization, void, session expiry (D-028 mode or no capture) | – | – | – | No posting: no money moved |

Notes:

- The P8b revised totals are illustrative line-allocation arithmetic. The real revision recomputes through `computeQuote` (ADR-0035), and the posting uses the revision's stored totals.
- P12 needs provider payout and balance data (a T-SETTLEMENT task, `settlementInfo` capability). It is listed so the clearing account has a defined exit. P12 depends on the D-018a settlement model: with Stripe Connect, flows to merchants differ.
- The fee of a capture booked to `unapplied_provider_receipts` (P11a) is posted as P2 too, at the capture or when the provider reports it later, once (D-060). A capture that is not identified as ours records no fee.
- A fee in a currency other than the attempt's is **not posted**. It opens `FEE_CURRENCY_MISMATCH`.

**Accounting-review questions (not decisions):**

1. **Principal or agent for online orders** (ADR-0034, open). P1/P3 follow the agent presentation used for cash: only commission and platform delivery fees are revenue.
2. **Recognition timing.** Is `customer_prepayments` released at delivery (P3), or at another point?
3. **Processing fees.** Are they a platform expense (P2), a merchant deduction, or split? Are fees on refunded or unapplied captures recoverable? If a provider returns a fee on refund, is it Dr clearing / Cr `expense_processing_fees`?
4. **The new code `unapplied_provider_receipts`.** Its name, class, and whether `refunds_payable` should be used directly (P10) for identified captures.
5. **Settlement-currency fees and payouts** (Stripe may settle in a currency other than YER): how to book them with no FX engine (D-004).
6. **Post-completion refund allocation** (P9): merchant clawback vs platform cost; commission reversal (D-032).
7. **Refund failed after success** (P7): is reinstating the liability right, or should a receivable be used?
8. **Disputes and chargebacks:** not designed (D-034).

## 9. Configuration, permissions, keys, events and jobs

### 9.1 Policy keys (ADR-0012 registry; typed zod, revisions, audit, optimistic concurrency)

| Key | Scopes | Permission | Fields (range) | Default |
|---|---|---|---|---|
| `payment.methods` (extended) | PLATFORM, COUNTRY, MARKET | `policies.finance.manage` | `card?: bool` | absent = off |
| `payments.online_collection` | PLATFORM, COUNTRY, MARKET | `policies.finance.manage` | `mode` enum (only `CAPTURE_AT_CHECKOUT` accepted until D-028); `paymentWindowSeconds` (300–86400 in the registry; the adapter also refuses a window outside the provider's verified session lifetime, section 12); `expiryGraceSeconds` (0–900); `maxAttemptsPerPayment` (1–5) | `CAPTURE_AT_CHECKOUT`; **window: no default (D-029)**; grace 300; attempts 3 |
| `payments.webhooks` | PLATFORM | `payments.providers.manage` | `toleranceSeconds` (60–600); `maxAttempts` (3–50); `retryBaseSeconds` (5–600); `retryMaxSeconds` (60–7200); `sweepSeconds` (15–600); `unqueuedAfterSeconds` (30–3600) | 300; 10; 30; 1800; 60; 120 |
| `payments.reconciliation` | PLATFORM, MARKET | `policies.finance.manage` | `firstDelaySeconds` (10–3600); `multiplier` (1.5–4, as a basis-points integer); `maxDelaySeconds` (300–86400); `escalateAfterChecks` (1–50); `escalateAfterSeconds` (300–604800); `attemptPendingSeconds`; `refundPendingSeconds`; `idempotencyReplayWindowSeconds` (0–43200); `providerNotFoundMinAgeSeconds` (≥ 86400); `notFoundConfirmations` (2–10); `sweepSeconds` | 60; 20000 bps (×2); 3600; 8; 21600; 3600; 172800; 3600; 172800; 3; 30 (**thresholds are D-033 proposals**) |
| `payments.refunds` | PLATFORM, MARKET | `policies.finance.manage` | `proposalExpiryHours` (1–720) | 72 |
| `retention.payment_webhook_payloads` | PLATFORM, COUNTRY | `retention.manage` | days | per D-023 (no invented statutory period) |

**Invariants not configurable:**

- signature verification;
- tolerance > 0;
- livemode and account checks;
- forward-only transitions;
- the refund limit;
- no provider switch after UNKNOWN;
- four eyes;
- no manual success;
- production disabled without the env flag.

**Environment (infrastructure, not policy):**

- `PAYMENTS_PRODUCTION_ENABLED` (default `false`);
- `PAYMENT_WEBHOOK_MAX_BYTES`;
- `PAYMENT_RETURN_BASE_URL` (allow-listed return and cancel URLs): `<public API address>/api/v1/payments/return`, where the API shows one fixed page that sends the customer back to the app and never says that a payment succeeded;
- the pinned Stripe API version, a constant in the adapter (ADR-0002 records the SDK pin).

Provider secrets live in the encrypted, write-only config credentials (ADR-0033): `secretKey` (restricted key recommended), `webhookSigningSecret`, optional `expectedAccountRef`. The adapter refuses a key whose prefix does not match the mode (`sk_test_`/`rk_test_` for SANDBOX).

### 9.2 Permissions (engineering choice, reversible; D-017 pattern)

| Permission | Roles | Used for |
|---|---|---|
| `payments.read` | SUPER_ADMIN, FINANCE, OPS_ADMIN, SUPPORT | Payment, attempt and refund views; case queue (read) |
| `refunds.propose` | SUPER_ADMIN, FINANCE, SUPPORT | Propose a manual refund (step-up) |
| `refunds.approve` | SUPER_ADMIN, FINANCE | Approve or reject (step-up, ≠ proposer) |
| `payments.reconcile` | SUPER_ADMIN, FINANCE | Recheck; propose and approve "not found" (step-up, four eyes) |
| `refunds.disburse` | SUPER_ADMIN, FINANCE | S7: record, confirm and reject a cash refund's disbursement (step-up; never deciding one's own record) and read its evidence |
| `orders.own` (existing) | CUSTOMER | Start or resume payment, read own payment status |

The authorization matrix suites get entries for every new route (`docs/authorization.md`).

### 9.3 Idempotency keys

| Where | Key | Lifetime |
|---|---|---|
| HTTP mutations (customer, admin) | `Idempotency-Key` header (existing platform, 72 h) | Not the webhook route |
| Provider: create session | `payment-attempt:<attemptId>` (ADR-0031) | Attempt life; replay only inside the window |
| Provider: expire, void, capture | `expire:<attemptId>`, `void:<attemptId>`, `capture:<attemptId>` | |
| Provider: refund | `refund:<refundId>` | |
| Automatic refund creation | `refunds.trigger_key` UNIQUE | Permanent |
| Webhook de-duplication | `(provider_config_id, provider_event_id)` UNIQUE | Permanent (row kept) |
| Outbox consumers | `processed_messages (consumer, message_id)` | Existing |
| Ledger | `(source_type, source_id, kind)` | Permanent |

`payment-provider.ts` gains `providerOperationKey(op: 'expire'|'void'|'capture'|'refund', id)` beside `paymentIdempotencyKey`.

### 9.4 Outbox events and handlers

| Event | Written by | Handler (kind) |
|---|---|---|
| `payment.webhook_received` | Webhook endpoint | `payments.webhook-apply` (transactional) |
| `payment.sync_requested` | Return-page poll, sweeps | `payments.attempt-sync` (external: provider read, then an apply tx) |
| `payment.attempt_expire_requested` | Deadline job, order closed | `payments.attempt-expire` (external) |
| `payment.void_requested`, `payment.capture_requested` | D-028 only | `payments.attempt-void`, `payments.attempt-capture` (external) |
| `refund.requested` | Any refund R1 | `payments.refund-execute` (external) |
| `payment.fee_followup_requested` | Capture applied without a fee (4.7) | `payments.capture-fee-followup` (external: provider read, then an apply tx) |
| `payment.captured`, `payment.failed`, `payment.expired`, `refund.succeeded`, `refund.failed` | Apply | Notifications and realtime (existing patterns; minimal payloads, ids only) |
| `order.placed` | `markPaid` (ordering) | Existing |

### 9.5 Worker jobs and sweeps

| Job | Cadence | Claim |
|---|---|---|
| Payment deadline (delayed job + sweep) | At the deadline and deadline + grace; sweep ~30 s | Order row lock |
| `PaymentWebhookSweeper` | `payments.webhooks.sweepSeconds` | `SKIP LOCKED` |
| `PaymentReconciliationJob` | `payments.reconciliation.sweepSeconds` | `SKIP LOCKED` + lease |
| Stuck `PROCESSING` refunds / `PENDING` attempts → case | Same sweep | `SKIP LOCKED` |
| Refund proposal expiry | Hourly | Conditional update |
| `CaptureFeeSweeper` (4.7) | ~30 s (the order sweep interval) | `SKIP LOCKED` + lease on the attempt |
| Webhook payload retention | Nightly retention run (`RetentionTarget`) | Existing |

## 10. Implementation slices

Each slice is one Sonnet-sized branch that follows the AGENTS.md Definition of Done. Integration tests run against real PostgreSQL. Concurrency tests use parallel transactions, as the existing ones do.

| Slice | After | Parallel with |
|---|---|---|
| **S1** Aggregate, tables, cash compatibility, fake end-to-end | – | – |
| **S2** Stripe adapter + Checkout | S1 | S3, S4 |
| **S3** Webhook inbox (+ case table) | S1 | S2, S4 |
| **S4** Refunds (automatic + manual four-eyes) | S1 | S2, S3 (the case table is already in S1) |
| **S5** Reconciliation engine + admin queue | S3, S4 | S6 |
| **S6** Online cancellation, amendments, completion | S4 | S5 |
| **S7** Cash refunds (liability vs disbursement) | S4 | S5, S6 |

All slices touch `payments.module.ts`, `schema.prisma` and `permissions.ts`. Expect trivial merge conflicts, and keep migrations in separate folders.

### S1: Payment aggregate (T-PAYMENT-001)

- **Files:**
  - `payments/domain/online-payment.ts`: states, ranking, transition tables, `decideCapture` (pure).
  - `payments/application/online-payments.service.ts`: `createOnlineObligation`, `startCheckout`, `applyProviderObservation`, `onOrderClosed` (void and expire only; refunds arrive in S4), `recordOnlineCompletion`.
  - `payments/application/order-payment.port.ts` (token + interface).
  - `ordering/application/order-payment.adapter.ts`.
  - `order.service.ts`: ONLINE path, AWAITING_PAYMENT.
  - `quote.service.ts`: card availability.
  - policy registry: `payment.methods.card`, `payments.online_collection`.
  - market readiness.
  - deadline job and sweep.
  - customer routes `POST /orders/:id/payment/checkout-session` and `GET /orders/:id/payment`.
  - online posting lines P1, P2 (when the fee is given), P3 in `payments/domain/online-postings.ts`.
  - the fake-sandbox adapter extended with session and URL semantics, a `status` script, and HMAC webhook signing (shared helper; for S3).
- **Migration `…_online_payment_aggregate`:**
  - `payments` columns, CHECKs, `UNIQUE(order_id, method)` with a pre-check, and the online-amount immutability trigger;
  - the `payment_attempt_status` enum;
  - `payment_attempts` with all CHECKs, partial unique indexes and the guard trigger;
  - `payment_transitions` (append-only);
  - `payment_reconciliation_cases` (section 3.7: table, partial unique index, CHECKs). S1 already opens `ATTEMPT_CREATE_UNKNOWN`, `ATTEMPT_UNKNOWN`, `UNAPPLIED_CAPTURE` and `REFUND_PENDING_S4` record-only cases;
  - policy default revisions (no window default: D-029);
  - grants.
- **Interim safety until S6 (captured money must never be stranded):**
  - Until S6 merges, the `payment.methods` schema refuses `card: true` outside the test environment (a `NODE_ENV=test` refinement, like the D-028 mode refusal). No real or staging market can enable online payment while closing paths cannot refund.
  - S1's `onOrderClosed` on a `CAPTURED` obligation never throws. A throw would block the D-006 expiry job forever. It opens a `REFUND_PENDING_S4` case (escalated) and lets the order close. S4 adds the refund branch and converts open cases of that kind into automatic refunds through a one-off idempotent job keyed by `order-closed:<orderId>`.
- **Acceptance:**
  - Cash flows are byte-for-byte unchanged (the existing suites pass).
  - An online order with the fake goes AWAITING_PAYMENT → (sync observation) CAPTURED → PLACED with the acceptance deadline from capture time. Completion posts P1 and P3.
  - The deadline cancels with PAYMENT_EXPIRED. A late capture is recorded UNAPPLIED with an escalated `UNAPPLIED_CAPTURE` case; S4's conversion job creates its automatic refund (`unapplied:<attemptId>`).
  - Closing a CAPTURED order opens `REFUND_PENDING_S4` and never blocks the closing path. `card: true` is refused outside tests.
  - Online stays unavailable unless `card` is on and a route exists.
- **Tests:**
  - unit: ranking/out-of-order, `decideCapture` matrix, posting balance;
  - integration:
    - partial indexes refuse two live attempts and two PRIMARY attempts (concurrent inserts, exactly one wins);
    - CHECK refuses captured > amount for PRIMARY;
    - the trigger refuses an amount or provider change;
    - two concurrent capture applications for one attempt → one transition, one P1;
    - capture racing customer cancel → either PLACED then a refund-needed record, or cancelled + UNAPPLIED, never both;
    - deadline race;
    - authz matrix for the new routes;
    - no provider call inside a DB tx (spy adapter asserts no open tx);
  - e2e: route validation.

### S2: Stripe adapter, test mode (T-PAYMENT-007)

- **Files:**
  - `payments/infrastructure/stripe/stripe-gateway.ts`: a thin interface over the SDK calls used (create, retrieve and expire Checkout Session; retrieve, capture, cancel and search PaymentIntent; create, retrieve and list Refund; retrieve balance transaction; `webhooks.constructEvent`). Its only implementation wraps the official `stripe` package.
  - `stripe-payment.adapter.ts`: implements the port, maps to observations, and holds the currency exponent table and mode/prefix checks.
  - `stripe-events.ts`: pure `toObservation`.
  - `stripe-gateway.stub.ts` (test).
  - Registry registration.
  - Env `PAYMENTS_PRODUCTION_ENABLED`.
  - Redaction paths for the action URL and secrets.
  - ADR-0002 version entry. Pin an SDK release older than the pnpm minimum age; never add `minimumReleaseAgeExclude`.
- **Migration:** none expected. If the registry needs `expected_account_ref`, add it as a credential field instead (encrypted).
- **Acceptance:**
  - A session is created with the attempt key, amount, currency, card only, metadata, expiry and return URLs.
  - Responses and events with a livemode mismatch are refused.
  - The adapter refuses `sk_live_` for SANDBOX and any PRODUCTION use while the flag is off.
  - Unknown currencies return `UNSUPPORTED`.
  - Section 12 facts are verified against current Stripe docs and recorded in the ADR. The table is part of the acceptance criteria.
- **Tests:**
  - unit with the stub: success, decline-then-success in the same session, timeout → UNKNOWN, expire race (expire refused because complete), idempotent replay returns the same session, exponent conversions (0/2/3 digits, refuse unknown), mapping of each handled event type;
  - webhook signatures with the SDK's offline test-header helper: valid, wrong secret, outside tolerance, altered body;
  - an optional live test-mode suite gated by `STRIPE_TEST_SECRET_KEY` (skipped and reported as skipped when absent).

**As built (webhook verification, T-PAYMENT-007).**

- `stripe-webhook.adapter.ts` implements the S3 port (header `stripe-signature`) with the SDK's `webhooks.constructEvent` on the raw bytes. The SDK only refuses old timestamps, so the adapter also refuses future ones and a tolerance outside 60–600. SDK error text is never logged. `stripe-events.ts` is the pure, SDK-free parser and mapper. It is registered when `PAYMENT_PROVIDER=stripe`, under the payment adapter's production rule. `StripePaymentAdapter.verifyWebhook` uses the same check (fixed 300 s) and `capabilities.verifyWebhook` is true.
- **Credentials:** `webhookSigningSecret` (`whsec_` plus at least 16 characters, else `STRIPE_WEBHOOK_SECRET_INVALID`) is a field of the sealed, write-only config credentials, next to `secretKey`. Replacing credentials replaces all fields: a replacement that leaves out a signing secret the config already has is refused (`STRIPE_WEBHOOK_SECRET_REQUIRED`), so a key rotation cannot silently disable webhooks. No migration.
- **One endpoint per environment:** each environment needs its own Stripe test account or webhook endpoint. Events for payments this environment does not know are retried until `DEAD` and open `WEBHOOK_UNMATCHED` cases.
- **Account:** Stripe sends `account` only on Connect events, which this platform does not use. `expectedAccountRef` is therefore refused for a Stripe config at write time (`STRIPE_ACCOUNT_REF_UNSUPPORTED`); the inbox still refuses an event naming a different account.
- **Mapping:**

| Stripe event | Effect |
|---|---|
| `checkout.session.completed` | `paid` → captured (`amount_total`, with the PaymentIntent reference); `unpaid` → processing |
| `checkout.session.expired` | expired |
| `payment_intent.succeeded` | captured (`amount_received`) |
| `payment_intent.canceled` | ignored: `checkout.session.expired` is the authoritative end of a hosted session, and expired-then-canceled would open a routine `STATE_CONFLICT` |
| `payment_intent.payment_failed` | ignored: a decline inside a hosted session does not end the attempt |
| `refund.created`, `refund.updated`, `refund.failed`, `charge.refund.updated` | refund evidence by `status`, matched by `metadata.refund_id` or the `re_` reference |
| `charge.refunded` | ignored: it names no single refund; the `refund.*` events do |
| anything else | stored, `IGNORED`, answered 200 |

- **Limitations (test mode):**
  - Events carry no processing fee. The fee is read afterwards and P2 is posted then (4.7), verified with the Stripe stub and signed fixtures only. Not verified against Stripe: when the balance transaction becomes readable, and its currency for a given account. The accounting questions of section 8 stay open.
  - Not run against Stripe: verified with SDK-signed fixtures only. The live suite (`stripe-live.spec.ts`) stays skipped without `STRIPE_TEST_SECRET_KEY`, and does not receive webhooks.

### S3: Verified durable webhook inbox (T-PAYMENT-003)

- **Files:**
  - `payments/presentation/payment-webhooks.controller.ts`;
  - `rawBody: true` in `api.bootstrap.ts` (and the e2e app factory);
  - `payments/application/webhook-inbox.service.ts`;
  - `payments/infrastructure/webhook-apply.handler.ts` (transactional);
  - `payment-webhook-sweeper.ts`;
  - the policy `payments.webhooks`;
  - a retention target.
- **Migration `…_payment_webhook_inbox`:**
  - `payment_webhook_events` (unique, status index, update-guard trigger);
  - grants.
- **Acceptance:**
  - 2xx is answered only after the event row and outbox row are committed.
  - Duplicate deliveries → one row and one transition.
  - Events delivered out of order (succeeded before session.completed; expired after paid) end in the correct final state.
  - Disabled configs are still processed.
  - A crash between commit and response → the provider retry is a duplicate no-op.
  - A crash after commit with the job lost → the sweep re-enqueues.
- **Tests:**
  - integration: signature failures store nothing; livemode and account mismatch → 400, nothing stored; 50 concurrent identical deliveries → one row; redelivered outbox message → no double posting; `DEFERRED` then attempt appears → applied; `DEAD` → case; payload sanitization (no PII keys stored); size limit;
  - e2e: raw body preserved byte-exact (signature over the exact bytes).

### S4: Refunds (T-PAYMENT-004)

- **Files:**
  - `payments/domain/refunds.ts`;
  - `payments/application/refunds.service.ts` (automatic creation, manual proposals, four eyes);
  - `refund-execute.handler.ts` (external);
  - the admin refund controller;
  - `onOrderClosed` refund branch;
  - postings P4, P5, P9, P10, P11a and P11b;
  - the `unapplied_provider_receipts` catalogue entry, marked proposed;
  - permissions `refunds.propose` and `refunds.approve`;
  - step-up on routes.
- **Migration `…_refunds`:**
  - the `refund_status` enum;
  - `refunds` (unique trigger key, idempotency, provider ref, CHECKs);
  - the `refunds_counters` trigger (with the D-030 edge refused);
  - `refund_requests` (CHECK proposer ≠ decider, immutability);
  - grants.
- **Acceptance:**
  - Every automatic cause in 6.1 creates exactly one refund in the cause's tx.
  - SUCCEEDED only from provider confirmation.
  - The cumulative limit is enforced by the DB.
  - Four eyes is enforced by user id.
  - A refund always uses the attempt's provider and key.
  - A superseding refund posts no second liability: `refunds_payable` for the chain equals one liability until a disbursement succeeds.
- **Tests:**
  - integration (chain): refund FAILED → superseding proposal approved → SUCCEEDED; the ledger shows one liability and one disbursement; `customer_prepayments` never goes negative.
  - integration:
    - concurrent proposals approved in parallel, whose sum exceeds the capture → one succeeds, the other gets 409, and the counters are exact;
    - a raw SQL insert bypassing the service is refused by the trigger or CHECK;
    - a replayed `refund.requested` after PROCESSING → same key, one provider refund (stub counts calls);
    - timeout → UNKNOWN keeps the reserve;
    - FAILED releases it;
    - the same user cannot approve their own proposal (including SUPER_ADMIN);
    - step-up required;
    - unapplied capture → automatic refund + P10;
    - refund for a disabled provider still executes;
    - ledger postings balanced and idempotent.

### S5: Reconciliation (T-PAYMENT-005)

- **Files:**
  - `payments/application/reconciliation.service.ts`;
  - `payment-reconciliation.job.ts` (external, lease);
  - admin case controller (list, detail, recheck, propose and approve not-found);
  - policy `payments.reconciliation`;
  - permission `payments.reconcile`;
  - metrics and alert rule;
  - runbook `docs/runbooks/payment-reconciliation.md`.
- **Migration:** none, or index tuning only (the table ships in S1).
- **Acceptance:**
  - UNKNOWN is never turned into FAILED without provider evidence or the four-eyes not-found path.
  - Session create is replayed only inside the window.
  - A refund create is never replayed outside the window.
  - Backoff is bounded.
  - Escalation fires at the thresholds.
  - No admin route can produce success.
- **Tests:**
  - integration:
    - timeout-then-success recovered (the T-PAYMENT-005 acceptance);
    - unknown refund later found succeeded → SUCCEEDED once;
    - two workers claim the same case → one check;
    - backoff schedule;
    - not-found guard rails (too young, too few checks, same approver, fresh check finds the object → refused);
    - a capture appearing after a not-found resolution → UNAPPLIED + refund;
    - evidence sanitized.

### S6: Online orders end to end (T-ORDER-008 follow-up, ADR-0019 follow-up)

- **Files:**
  - `staff-orders.ts`: remove `ONLINE_CANCELLATION_UNSUPPORTED`, call `onOrderClosed`;
  - `order-revisions.ts`: remove `ONLINE_REVISION_UNSUPPORTED`, call `onRevisionApproved` (P8a);
  - `order-actions.ts` (customer cancel PLACED, merchant reject, expiry);
  - the `CancellationPaymentConsequence` values;
  - `recordOnlineCompletion` with revisions (P8b);
  - customer status projection `CANCELLED_REFUND_*`;
  - merchant and admin UI labels (ar/en);
  - Playwright specs updated (the manager runs them).
- **Migration `…_online_cancellation_consequences`:** enum values only.
- **Acceptance:**
  - Every D-007 row in 4.3 produces the documented consequence.
  - The amendment refund equals the payable difference.
  - The completion posting nets prepayments to zero.
  - A late capture after any cancellation is refunded and never reopens the order.
- **Tests:**
  - integration matrix over (order state × payment state × actor);
  - revision + refund atomicity (failure rolls back both);
  - concurrent amendment approval vs customer cancel;
  - completion with prior refunds.

### S7: Cash refunds (D-012 liability vs disbursement)

- `refunds.method='CASH'`, `refund_disbursements` (migration `…_cash_refund_disbursements`), four-eyes confirmation, postings, overpayment-suspense source (ADR-0017 follow-up).
- **Tests:** the reserve ≤ collected limit; disbursement confirmed by a different user; no SUCCEEDED without a disbursement.
- **Built:** see "As built" in §6.4.

**Suggested TASKS.md status text (for the manager):** "Design ready (ADR-0036, docs/payment-lifecycle.md); slices S1–S7; S1 can start once D-035 (extra online obligation edges) is approved; D-028–D-035 proposed."

## 11. Failure and crash scenarios

| # | Scenario | Expected outcome |
|---|---|---|
| F1 | Crash after the attempt is committed, before the provider call | Attempt `CREATED`. The client retry reuses it with the same key; if abandoned, the deadline closes the order and the sweep opens `ATTEMPT_CREATE_UNKNOWN`, which replays inside the window (no money moves on create) |
| F2 | Provider created the session, the response was lost | Attempt `UNKNOWN`. Retry with the same key returns the same session (A2). A capture webhook arriving first is `DEFERRED` until the reference is known, or it matches by `metadata.attempt_id` (preferred; works without the ref) |
| F3 | Customer paid; our webhook endpoint was down | The provider retries delivery. Meanwhile the deadline job's expire call sees "complete" and applies the capture (4.4 step 1). After the grace period, a capture becomes UNAPPLIED and is refunded |
| F4 | Crash after the inbox commit, before 2xx | Provider retry → `ON CONFLICT DO NOTHING` → 200; processed once |
| F5 | Crash in the worker during apply | Tx rolled back; the outbox message is not marked processed → redelivered; the lease expires; idempotent apply |
| F6 | Outbox message lost after the relay dispatched it | ADR-0008 redispatch; `PaymentWebhookSweeper` as a second net |
| F7 | Two webhooks (session.completed, payment_intent.succeeded) for one capture, processed concurrently | Both lock order → payment → attempt; the first applies; the second sees `CAPTURED` (rank) → `DUPLICATE`; one P1 |
| F8 | Capture arrives after customer cancel | Order terminal → UNAPPLIED, automatic refund (`unapplied:<id>`), P10; the order stays cancelled |
| F9 | Customer opens two sessions in two tabs and pays both | The second session cannot exist (one live attempt). If a prior attempt's provider expiry failed and both were captured: the second is UNAPPLIED → refund + case |
| F10 | Refund job crashes after the provider accepted, before the outcome was committed | Refund `PROCESSING`; redelivery replays `refund:<id>` (same provider refund) or the webhook confirms; never a second refund |
| F11 | Refund call timeout beyond the replay window | `UNKNOWN`, reserve held; reconciliation lists the refunds of the charge by `metadata.refund_id`; never re-created outside the window |
| F12 | Provider reports a refund failed after success | D-030 pending: case `REFUND_FAILED_AFTER_SUCCESS`, no state change; after approval: R6 + P7, liability reinstated |
| F13 | Provider config disabled while payments are open | No new attempts; webhooks, refunds and reconciliation of existing ones continue (DC-004) |
| F14 | Admin tries to mark an UNKNOWN payment as paid | No such route; only a recheck from provider evidence. "Not found" requires age, evidence and four eyes |
| F15 | Webhook with a valid signature from the wrong environment or account | 400 before storage, metric; nothing changes |
| F16 | Database restored from backup (D-024) | Unique provider refs, idempotency keys and ledger source keys prevent re-posting. Attempts and refunds that were non-terminal at the restore point are swept into cases and resolved from provider evidence before any new call |
| F17 | Amount mismatch on a capture (should never happen) | UNAPPLIED, automatic refund of the actual amount, `AMOUNT_MISMATCH` case; order not placed. The customer can retry inside the window with a new attempt only after the mismatched attempt is terminal |
| F18 | Redis down | Webhooks still persist (PostgreSQL only); processing resumes from outbox rows when the relay is back; sweeps are DB-driven |

## 12. Provider facts to verify in S2 (do not rely on these until verified)

The design stays safe if any of these differ: reconciliation looks up by stored reference or metadata before any replay, and every replay window is configuration. S2 must confirm each item against current Stripe documentation and record the result in ADR-0036.

| Fact assumed | Why it matters | Safe fallback if different |
|---|---|---|
| Checkout Session `expires_at` has a minimum (believed 30 min) and maximum (believed 24 h) | Payment window lower bound (D-029); create-unknown resolution | Clamp the window to the provider range; the policy range is validated against the adapter |
| Idempotency keys are retained for a limited time (believed ≥ 24 h) | `idempotencyReplayWindowSeconds` default must be below it | Lower the window; rely on lookup |
| A decline inside Checkout leaves the session open for retry | Attempt stays `REQUIRES_ACTION` | Map to A9 instead |
| Manual capture (`capture_method=manual`) is supported in Checkout, and its authorization validity period | D-028 only | Keep D-028 off |
| PaymentIntent metadata is set from `payment_intent_data.metadata` | Matching by `attempt_id` | Use session id → PI lookup |
| Search API by metadata is eventually consistent and may be unavailable in some regions | Not-found evidence needs repeated checks over time | Rely only on list or retrieve by reference |
| YER is a supported presentment currency, and its Stripe exponent matches ours; GCC three-decimal currencies need amounts ending in 0 | Amount conversion; `UNSUPPORTED` for unverified currencies | Refuse the currency (no fallback route) |
| Fees and balance transactions are in the account's settlement currency | P2 currency check | `FEE_CURRENCY_MISMATCH` case |
| A refund can move from succeeded to failed (`refund.failed`) | D-030 | Edge never used |
| The webhook signature scheme and default tolerance (believed 300 s), the SDK helper for offline test signatures. **Checked in the pinned SDK (23.2.0):** default 300 s, one-sided check, `generateTestHeaderString` exists; not checked live | S3 tests without keys | Implement HMAC verification as documented |
| Maximum webhook payload size | `PAYMENT_WEBHOOK_MAX_BYTES` | Raise the limit |
| Account eligibility for a Yemen-based business; Connect | Production (D-018a) | Production stays disabled |

## 12a. Manager review notes (Opus, 2026-12-11)

The design is approved for implementation, with these binding additions to S1/S2:

1. **Reusing a `CREATED`/`UNKNOWN` attempt after a failed create (4.1 step 3).** Reuse the same key only inside the provider's verified idempotency-retention window (section 12). Outside it, first search the provider by `metadata.attempt_id`. If a session is found, adopt it (A2), or expire it. Only after the provider confirms there is no open session may the attempt end (A4/A9) and a new attempt start. Never create a second payable session for one attempt.
2. **A second capture on the same attempt.** Example: two hosted sessions bound to one attempt both paid. The attempt row keeps a single `captured_minor`. S1 must still record the extra provider payment and not drop it: store it as a reconciliation case (`STATE_CONFLICT`) with its provider reference and amount, and have S4 refund it by provider reference. Add an integration test.
3. **Lock order with the `refunds_counters` trigger.** Services must lock the attempt row (`SELECT … FOR UPDATE`) before inserting or updating a refund. The trigger's attempt update then never takes that lock first, so it cannot deadlock against the documented order.
4. **Interim gate.** The `card: true` refusal outside `NODE_ENV=test` is a hard requirement until S6 merges. Removing it is part of S6's acceptance. **S6 review:** the gate stays until failed-delivery refunds exist, because a `FULFILLMENT_FAILED` order still has no automatic refund (§4.3), so not every closing path can refund. **2026-12-28 (D-174):** the gate opens on staging too, where only test money exists (`sk_test_` keys). It stays closed in production for the reason above.

## 13. Open decisions proposed

D-028 to D-035 are in [open-decisions.md](open-decisions.md#still-open-owner-decisions), each with a recommended default. D-035 covers the obligation edges in 2.1 that extend the D-005 online diagram (O2–O4, O7 and O9 from `REQUIRES_ACTION`/`UNKNOWN`, `PENDING → VOIDED`). The accounting-review questions are listed at the end of section 8.
