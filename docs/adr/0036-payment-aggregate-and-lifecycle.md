# ADR-0036: Online payment aggregate, webhook inbox, refunds and reconciliation

- **Status:** Proposed design (2026-12-11). Implementation follows the slices in [`payment-lifecycle.md`](../payment-lifecycle.md#10-implementation-slices). The design has no accounting approval (D-012/D-013). Production card payments stay disabled (D-018a).
- **Implements:** D-005 (payment and refund states), D-006 (deadlines), D-007 (cancellation refunds), D-012 (refund liability separate from disbursement), D-015 (online amendments), D-017b (four eyes), D-018/D-018a (Stripe test mode, hosted collection), DC-001/DC-004 (configuration).
- **Builds on:** [ADR-0005](0005-outbox-and-jobs.md)/[ADR-0008](0008-outbox-delivery-guarantees.md) (outbox), [ADR-0009](0009-ledger.md) (ledger), [ADR-0012](0012-policy-configuration.md) (policies), [ADR-0027](0027-step-up-authentication.md) (step-up), [ADR-0031](0031-payment-provider-port.md) (port), [ADR-0033](0033-payment-provider-registry.md) (registry), [ADR-0034](0034-accounting-chart-and-reports.md) (chart), [ADR-0035](0035-order-revisions-and-amendments.md) (revisions).
- **Proposes owner decisions:** D-028 to D-035 in [`open-decisions.md`](../open-decisions.md).

## Context

The payments module has the following:

- the cash obligation (`payments`, T-PAY-CASH-001);
- a provider port with capability flags and attempt-derived idempotency keys (ADR-0031);
- a deterministic in-process fake;
- a provider registry and route resolver (ADR-0033).

It has no online lifecycle. Ordering refuses online cancellation (`ONLINE_CANCELLATION_UNSUPPORTED`) and online revisions (`ONLINE_REVISION_UNSUPPORTED`). Quotes refuse `ONLINE` (`PAYMENT_METHOD_UNAVAILABLE`). The owner's directive asks for these:

- a separate payment aggregate, coordinated with the registry;
- Stripe test mode through hosted collection;
- a durable, verified webhook inbox;
- controlled hybrid refunds;
- reconciliation of uncertain outcomes;
- online amendments.

Throughout, cash behaviour must stay unchanged.

## Decisions

1. **The obligation and its attempts are separate rows.**
   - `payments` stays the per-order obligation: one row per (order, method), now enforced by a unique index. Cash rows and their states are unchanged.
   - An online obligation gains these fields:
     - a snapshotted collection mode;
     - the payment deadline;
     - `captured_minor`;
     - the id of its single *primary* attempt.
   - `payment_attempts` holds one provider collection each (one Stripe Checkout Session or PaymentIntent). Each attempt carries:
     - provider config and mode;
     - the idempotency key `payment-attempt:<id>`;
     - provider references;
     - its own money counters: authorized, captured, refund reserved, refunded.
   - All changes to these rows, and to refunds, go to the append-only `payment_transitions`.
2. **The obligation amount is frozen when the online obligation is created.**
   - The obligation amount is the confirmed exact payable (no cash rounding). It never changes.
   - An approved revision (D-015) that lowers the payable after capture becomes a **refund** against the primary attempt. It never edits the obligation.
   - Every money CHECK therefore compares only values that only grow (`captured ≤ amount`, `refunded ≤ refund_reserved ≤ captured`). No later slice has to relax a money constraint.
   - Under authorize-then-capture (if D-028 approves it), a reduction before capture lowers the amount to capture instead.
3. **Duplicate collection is prevented, and detected when prevention fails.**
   - A partial unique index allows at most one *live* attempt per obligation (`CREATED, REQUIRES_ACTION, PENDING, AUTHORIZED, UNKNOWN`).
   - A second partial unique index allows at most one `capture_role = 'PRIMARY'` attempt.
   - A new attempt can start only after the previous one is provider-confirmed `FAILED`, `EXPIRED` or `VOIDED`.
   - Any capture that cannot become primary is recorded as `UNAPPLIED` on its attempt: a late capture after cancellation, a second capture, or an amount, currency, market or metadata mismatch. It never touches the obligation or the order. It immediately triggers an automatic full refund of that attempt and opens a reconciliation case.
   - A late capture therefore never reopens a cancelled order (D-005).
4. **The payment policy is configuration, but the approved behaviour is the only one enabled.**
   - `payments.online_collection.mode` defaults to `CAPTURE_AT_CHECKOUT`. This is what D-005 approves: an order becomes `PLACED` only after a confirmed capture.
   - `AUTHORIZE_THEN_CAPTURE_AT_ACCEPTANCE` is designed and kept behind proposed decision D-028. The policy schema refuses it until the owner approves it.
   - The mode, deadline and attempt limit are snapshotted on the obligation (DC-004).
5. **Stripe hosted collection uses Checkout Sessions** (`mode=payment`, card only at first). It does not use PaymentIntents with an embedded Payment Element.
   - Card data never touches our apps or servers.
   - SCA/3DS is handled on Stripe's page.
   - Web and Flutter clients only open a URL, with no Stripe client SDK.
   - The session's PaymentIntent carries our attempt, payment, order and market ids as metadata, for evidence and reconciliation.
   - **Rejected:** PaymentIntents with an embedded Payment Element (client SDKs in two Flutter apps and the web, a larger PCI and UX surface, no benefit for test mode). Payment Links (no per-order amount control or idempotency). Direct card API (stores or proxies card data).
6. **The Checkout Session is created synchronously, after the attempt is committed.**
   - `POST /orders/:id/payment/checkout-session` works in four steps:
     1. It commits the attempt (`CREATED`).
     2. Outside any transaction, it calls the provider with the attempt's idempotency key.
     3. It stores the session reference and URL (`REQUIRES_ACTION`).
     4. It returns the URL.
   - A timeout leaves the attempt `UNKNOWN`. A retry from the client replays the same key. Reconciliation resolves an attempt the client abandons.
   - **Rejected:** initiating from an outbox job, as row 2 of the order-lifecycle transition table suggested. The customer needs the redirect URL in the same interaction. Persist-before-call and the stable key give the same crash safety. The order-lifecycle table now points here.
   - Every other provider call runs from outbox jobs: expire, void, capture, refund and status sync.
7. **Webhooks go through a durable inbox, and a transactional handler applies them.**
   - **Endpoint:** each provider config has its own (`/payments/webhooks/:providerKey/:configId`). It is public, reads the raw body, and is exempt from the idempotency layer, with rate and size limits.
   - **Verification, by the adapter:** the signature over the raw bytes, with the stored signing secret and a bounded timestamp tolerance.
   - **Match against the config:** `livemode` must match the config mode, and the provider account must match the configured account.
   - **Storage:** the endpoint stores a sanitized event, unique by (config, provider event id), and appends `payment.webhook_received` to the outbox in the same transaction. Only then does it answer 2xx.
   - **Processing** happens in the worker, in a **transactional** handler (DB only, no provider calls). It uses the signed event as a provider observation and applies forward-only transitions, after checking amount, currency, market, order and metadata.
   - An event that needs a provider read (unknown references, ambiguous state) is not resolved inline. It opens or advances a reconciliation case, and an **external** job does the read.
   - Configs that are disabled still verify and process webhooks, and still reconcile (DC-004).
8. **One function applies all provider observations.**
   - `applyProviderObservation(tx, attemptId | refundId, observation)` is the only code that changes attempt and refund states. The webhook handler, the status sync, the return-page poll and reconciliation all call it.
   - It ranks states and ignores stale or out-of-order observations. Transitions are idempotent (no-op on repeat).
   - Before any change it takes the locks in the global order: **order → delivery → courier → payment → attempt → refund → reconciliation case**. This extends the session-13 rule (order → delivery → courier), and existing cash paths already update `payments` after those three rows.
   - It reads the attempt without a lock to find the order, locks the order through the ordering port, then re-reads its own rows `FOR UPDATE`.
9. **Refunds keep the D-005 states; four-eyes approval is a separate record.**
   - `refunds` is one provider (or cash) refund, with the states REQUESTED → PROCESSING → SUCCEEDED | FAILED | UNKNOWN (UNKNOWN → SUCCEEDED | FAILED).
   - Manual refunds start as a `refund_requests` proposal (PROPOSED → APPROVED | REJECTED | CANCELLED). A *different* user must approve it, with step-up for both people (D-017b). Only approval creates the `refunds` row.
   - Automatic refunds are created by deterministic rules, in the same transaction as their cause. Each is keyed by a unique trigger key so it is created at most once.
   - **Reserve rule:** a refund row reserves its amount against the attempt when it is inserted, through a trigger. The reserve is kept in REQUESTED, PROCESSING, UNKNOWN and SUCCEEDED. It is released only by FAILED. The trigger keeps `refunded_minor ≤ refund_reserved_minor ≤ captured_minor` under the CHECKs, so the sum of succeeded, pending and unknown refunds can never exceed the captured amount, whatever the application code does.
   - A provider can report that a succeeded refund failed later. Handling that needs the edge SUCCEEDED → FAILED, which D-005 does not include, so it is **proposed as D-030**. Until the owner approves it, that event is recorded on a reconciliation case and does not change state.
10. **Uncertain outcomes are reconciled, never guessed.**
    - `UNKNOWN` is never `FAILED`. Before any new money-moving call, the original provider is queried by the stored reference, the metadata, or a replay of the same idempotency key inside a bounded replay window. The route resolver is never consulted again for that operation (ADR-0033). The provider is never switched automatically.
    - `payment_reconciliation_cases` holds the following:
      - persistent state;
      - a configurable bounded exponential backoff;
      - escalation thresholds;
      - sanitized evidence snapshots;
      - an admin queue.
    - Admins can trigger a live recheck. An outcome is applied only from what the provider returns.
    - Admins can never set CAPTURED or SUCCEEDED by hand.
    - The only manual terminal resolution is "not found at the provider". It needs a minimum age, repeated not-found evidence and four eyes. It moves the attempt to `FAILED` (`PROVIDER_NOT_FOUND`). A capture that appears later is handled as an `UNAPPLIED` capture and refunded.
11. **Ledger postings use the ADR-0034 codes.** One new code is proposed, `unapplied_provider_receipts` (liability), for receipts that cannot be identified. Postings are written in the same transaction as the state change and are idempotent through `(source_type, source_id, kind)`. Fees post only when the fee currency equals the attempt currency. Otherwise a case is opened (no FX engine, D-004). See the [posting matrix](../payment-lifecycle.md#8-ledger-posting-matrix-online-flows).
12. **Production is disabled.**
    - An environment flag, `PAYMENTS_PRODUCTION_ENABLED`, defaults to `false`. While it is false, the API refuses PRODUCTION configs for every adapter.
    - The Stripe adapter checks that the key prefix matches the config mode.
    - `livemode` is checked on every response and webhook.
    - Tests run against a deterministic `StripeGateway` stub, and use the SDK's own offline signature helper for webhooks. A live test-mode suite runs only when test keys are present, and is reported as skipped otherwise.

## Rejected alternatives

| Alternative | Why rejected |
|---|---|
| Add online columns to `payments` only (no attempts table) | It cannot represent retries, duplicate captures, per-charge refund limits or the binding of one provider to one key |
| Edit the obligation amount on amendments | It breaks the money CHECKs (captured would exceed the obligation) and loses the record of what was actually collected; a refund is the truthful record |
| `refunds` with extra states for approval | It changes the approved D-005 refund machine; a separate proposal record keeps it intact |
| Process webhooks synchronously in the HTTP request | A crash after 2xx would lose the event; slow processing would cause provider retries and timeouts; the HTTP path should only verify and persist |
| Fetch the provider object for every webhook | It adds a network dependency to every event; signed events plus forward-only ranking are enough; a fetch happens only for ambiguous cases, through reconciliation |
| Switch to the next route after a timeout | Forbidden (D-018a, ADR-0033): risk of double charge |
| Admin "mark as paid" or "mark refund succeeded" | Trusts something other than the provider; forbidden by the directive |
| Customer wallet or store credit for failed refunds | Forbidden (D-012) |

## Consequences

- Six new tables: `payment_attempts`, `payment_transitions`, `refunds`, `refund_requests`, `payment_webhook_events`, `payment_reconciliation_cases`, plus columns and indexes on `payments`. Triggers enforce the money counters, refund transitions and immutability.
- Ordering implements a new `OrderPaymentPort` (defined in payments), so payments can lock the order and move it to PLACED or CANCELLED without importing ordering. Ordering keeps calling `PaymentsService` for obligation creation, cancellation consequences and revisions.
- The `payment.methods` policy gains an optional `card` flag (absent = off), so existing revisions still parse. Market readiness counts an enabled card route only when `card` is on.
- New permissions, all engineering choices pending confirmation: `payments.read`, `refunds.propose`, `refunds.approve`, `payments.reconcile`.
- Stripe facts this design depends on are listed for verification in S2. They include Checkout expiry bounds, idempotency-key retention, currency exponents and fee currency. Nothing in the design is correct only if those facts hold, because reconciliation always looks up by reference before any replay.
- Real-money use still needs D-018a production eligibility, the settlement model (Stripe Connect or not) and accounting approval of the posting matrix.

## Addendum: S2 results, Stripe adapter (T-PAYMENT-007, 2026-12-11)

Test mode only. Hosted Checkout (`ui_mode: hosted_page`, `mode: payment`), cards only (`allowed_payment_method_types: ['card']`; this SDK version has no `payment_method_types` create parameter), our key `payment-attempt:<id>`, `metadata` and `payment_intent_data.metadata` = `attempt_id`, `payment_id`, `order_id`, `market_id`. The adapter and registry refuse use unless the config mode is SANDBOX, the key starts with `sk_test_`, every response has `livemode=false`, and (when `NODE_ENV=production`) `PAYMENTS_PRODUCTION_ENABLED` is on; PRODUCTION mode for Stripe is always refused (`TEST_MODE_ONLY_ADAPTER`).

Consequences found while implementing:
- An open Checkout Session has **no PaymentIntent** until the customer pays. The port's `REQUIRES_ACTION.providerPaymentId` is therefore optional (S1 stored it as the payment reference, which would have stored a `cs_` id there). Search by PaymentIntent metadata cannot find an unpaid session, so `findByAttempt` lists sessions by creation time and filters on `metadata.attempt_id` (consistent), and uses the Search API only for paid intents.
- `PaymentProvider.findByAttempt` (optional) implements §12a 1 at adapter level (`FOUND`, `NONE`, `INCONCLUSIVE`). **Wiring it into the "after the replay window" branch of `OnlinePaymentsService` is not done in S2** (that branch still opens `ATTEMPT_CREATE_UNKNOWN`); it belongs to the service owner (S1/S5). *(Wired since: `OnlinePaymentsService.lookupAttempt`.)*
- A session cannot outlive the payment deadline, but Stripe's minimum is 30 minutes: the adapter clamps `expires_at` into [attempt created + 35 min, attempt created + 23 h 59 min]; the deadline job still expires the session at the deadline. It counts from the attempt, not the clock, so every replay sends the same value (changed 2026-12-30, see the last addendum).

### §12 verification (sources: Stripe docs read 2026-12-11)

| Fact | Result |
|---|---|
| `expires_at` range | **Verified**: 30 minutes to 24 hours after creation (API reference, create Checkout Session). |
| Idempotency retention | **Verified**: keys are removed once at least 24 hours old; max key length 255; a reused key with different parameters errors. `idempotencyReplayWindowSeconds` must stay below 24 h. |
| Decline inside Checkout leaves the session open | **Not verified** (docs fetched do not state it). Adapter maps an open session to `REQUIRES_ACTION` regardless; the live suite does not exercise a decline. |
| Manual capture in Checkout | **Verified**: `payment_intent_data.capture_method=manual`; card authorizations last 7 days (Visa merchant-initiated 5 days). D-028 stays off; not implemented. |
| PaymentIntent metadata from `payment_intent_data.metadata` | **Not verified against the live API**; the request is built that way (asserted against the SDK's wire format) and the adapter reads attribution from the PaymentIntent. If it were absent the capture is reported with empty metadata and S1 refuses it (identity check), never applies it. |
| Search API | **Verified**: normally searchable within 1 minute, not a read-after-write API, unavailable to businesses in India; syntax `metadata['key']:'value'`. Treated as eventually consistent; failure gives `INCONCLUSIVE`. |
| YER presentment and exponent | **Verified 2026-12-28** on docs.stripe.com/currencies: YER is in the presentment list and not among the zero-decimal or special currencies, so two decimals, as ours. Which currencies an account may charge depends on its country, and Stripe has a minimum amount per charge. Supported table: USD, EUR, GBP, AED, SAR, YER (2 digits), JPY, KRW (0), BHD, KWD, OMR (3, amount must end in 0). The other entries come from Stripe's published rules as known to the implementer: **re-confirm before widening the table**. Other currencies are refused. |
| Fees and balance transactions in the settlement currency | **Not verified**; the adapter reports the fee in the balance transaction's own currency and S1 refuses a fee in another currency (`FEE_CURRENCY_MISMATCH` path). |
| `refund.failed` after succeeded | **Not verified**: docs say a refund "can fail" and name the event, but not a succeeded→failed transition. S4. |
| Webhook tolerance | Documented default is 5 minutes (relayed from a summarised page; confirm). Payload size limit: not stated. S3. |
| Eligibility of a Yemen-based business; Connect | **Not eligible as far as the docs show**: Yemen is not on Stripe's supported-country list. Production stays disabled. Needs an owner decision (D-018a). |

An optional live suite (`stripe-live.spec.ts`) runs only when `STRIPE_TEST_SECRET_KEY` is set. It was widened and first run on 2026-12-30 (last addendum), which supersedes the "Not verified" rows above where it says so.

## Addendum: S5 results, reconciliation (T-PAYMENT-005, 2026-12-12)

Choices made while implementing, each on the cautious side of the design:

- **Only checkout (§12a 1) and a four-eyes approval end an attempt on "nothing found".** A `NONE` answer in the job only counts towards the not-found confirmations.
- **"Not found" also requires that no provider reference was ever stored.** An object the provider once named cannot be declared missing.
- **Confirmations** are the unbroken trailing run of not-found checks, counting entries at least one hour apart. Any other answer restarts the run.
- **Rejecting a proposal** also needs a user other than the proposer. A new "pending" answer from the provider withdraws an open proposal.
- **Refund reconciliation is read-only.** Creating a refund stays with the execution service, which respects the S4 refund-review hold and never creates outside the replay window.
- **Fixed on the way:** the S2 §12a 1 branch opened `ATTEMPT_CREATE_UNKNOWN` inside a transaction that the following refusal rolled back; the case is now committed first.

Known limits (the `expires_at` replay limit listed here was removed on 2026-12-30): Refund mismatch cases on already-terminal refunds have no resolution route yet.

## Addendum: the processing fee of an applied capture (T-PAYMENT-007, 2026-12-22)

Provider events carry no fee and `CAPTURED` is terminal, so a webhook-applied capture never got its P2 line. The design is in payment-lifecycle §4.7. Choices, each on the cautious side:

- **A late fee is not a new transition.** The capture stays a `DUPLICATE`; only `fee_minor` (set-once) and P2 change. No posting rule, rule version or ledger engine change.
- **The identity checks of a capture apply to a late fee**, plus the amount. A capture that fails them no longer records a fee at capture time either (it used to, for unapplied captures).
- **Fee anomalies are `STATE_CONFLICT`, not `AMOUNT_MISMATCH`**, because a successful unapplied refund resolves the latter automatically.
- **Unapplied captures booked by P10 get P2**; P11a and foreign-currency captures do not. Whether such fees are recoverable, or P11a money should carry one, is an accounting question (payment-lifecycle §8).
- **The automatic reads are bounded** (24 reads or 3 days from the first one) and end in one `FEE_NOT_REPORTED` case that only a person rechecks.
- **Fixed on the way:** the refund backfill selected foreign-currency unapplied captures and posted P11a with the foreign amount in the attempt's currency. It now skips them.

Verified with the fake sandbox provider and the Stripe gateway stub with SDK-signed events only. Nothing was run against Stripe at the time.

## Addendum: first live test-mode run (T-PAYMENT-007, 2026-12-30)

A real Stripe test account (United States, settles in USD), `stripe@23.2.0` (API `2026-11-18.endive`; the account's events come as `2026-12-16.endive`), `livemode=false` throughout.

**Defects found and fixed:**

- **A replayed create was refused.** `expires_at` was derived from the clock, so with a payment window near Stripe's minimum (D-029 proposes 30 minutes) a replay sent another value and Stripe answered with an idempotency error. It now derives from the attempt's creation time.
- **Adaptive Pricing is on by default**, offering the customer a local currency at Stripe's rate. Sessions now send `adaptive_pricing.enabled=false`: the order's currency is charged (D-004).
- **A refused create was recorded as unknown.** A 4xx refusal (for example below the card minimum of about 0.50 USD) is now `DECLINED`, so the attempt fails (A4) instead of waiting for reconciliation.

**Observed:**

| Fact | Result |
|---|---|
| Idempotency | A replay returns the stored session or refund. Other parameters: idempotency error. A call while the first is running: HTTP 409, body type `invalid_request_error`, code `idempotency_key_in_use` (the SDK raises `StripeAPIError`), for session and refund creates; read as unknown. 409, 429, that code and `lock_timeout` are never a definitive refusal, whatever the type. A **refused** request also uses up its key |
| Card minimum | Sessions below about 0.50 USD (converted) are refused. Nothing in the platform checks this before the order is placed |
| Fee | No balance transaction on the first read after a capture; it appears seconds later (the follow-up of §4.7 is needed) |
| Fee currency | Always the settlement currency: a EUR or JPY charge has a USD fee. Every capture outside the settlement currency therefore ends in `FEE_CURRENCY_MISMATCH` |
| PaymentIntent events | Carry no fee. `charge.updated` follows with the balance transaction id and is ignored |
| Refund object | Has no `livemode` field; the test-mode guard for refunds rests on the `sk_test_` key and the event's `livemode` |
| Amount exponents (from Stripe's own refusal messages) | Confirmed: EUR, GBP, AED, SAR (2), JPY, KRW (0), YER (2); USD by the captures |
| BHD, KWD, OMR | **Not verifiable:** this account refuses them without a bank account in that currency |
| YER | Accepted as a presentment currency by this account, with 2 decimals. In the table since T-PAYMENT-010 (D-174, staging only). The fee comes in the settlement currency, so each capture opens `FEE_CURRENCY_MISMATCH` (D-004) |
| Refund `succeeded` then `failed` | **Observed** with Stripe's test method `pm_card_refundFail`: `refund.failed` came more than five minutes after the `succeeded` answer (`failure_reason: expired_or_canceled_card`). Our parser reads the real event as a refund failure; the inbox then opens `REFUND_FAILED_AFTER_SUCCESS` (D-030, open). A settled refund is not read again by reconciliation, so without the webhook the platform does not learn of it |
| Declined card (API) | The intent stays `requires_payment_method` and is never read as captured |

**Still not verified** (needs the hosted page or time): `checkout.session.completed` from a real payment; that a session's PaymentIntent carries `payment_intent_data.metadata`; that a decline inside Checkout leaves the session open; delivery by Stripe to a real endpoint.
