# Session 82 (2026-12-30): Stripe adapter against a real test account (T-PAYMENT-007)

Test mode only (`livemode=false` throughout). Production card payments stay disabled.

## Proven against real Stripe

- Live suite (17 tests): card-only session in the order's currency, replay, same key with other content, a later replay at the minimum window, status, find by attempt, expire twice, refused create, captures (amount, currency, metadata, fee), a fee in another currency, a declined payment, part and full refunds, simultaneous refunds with one key, a pending refund, unknown refunds.
- Real events through our webhook route and inbox, against PostgreSQL (3 tests): capture applied once, a bad signature refused, an expired session, a late capture refunded through Stripe with refund events out of order.
- By hand: a refund that turned from `succeeded` to `failed`; our parser reads the real `refund.failed`.

## Not proven

- Anything that needs the hosted page: a real `checkout.session.completed`, the PaymentIntent metadata of a session, a decline inside Checkout. The network policy allows `api.stripe.com` only; `checkout.stripe.com` and `js.stripe.com` were not tried.
- Delivery by Stripe to a real endpoint; events were signed here with a made-up secret.
- BHD, KWD, OMR (the account refuses them). Stripe's published currency page (`docs.stripe.com` is blocked); exponents were read from refusal messages instead.

## Fixed

1. A replayed create sent another `expires_at` and Stripe refused the key.
2. Adaptive Pricing was on by default.
3. A refused create was recorded as unknown instead of `DECLINED`.

`online-payments.service.ts` now builds its create request with `createRequest`, so both callers send the same thing. None of the files of T-SETTLEMENT-002 changed.

## After review

`DECLINED` (and a refund's `FAILED`) now needs an `invalid_request` with a 4xx status other than 409 and 429; `normalise` reads 409, 429, `idempotency_key_in_use` and `lock_timeout` as not definitive, whatever the type.

Two simultaneous creates with one key, on the real account (checkout sessions and refunds): one succeeds, the others get HTTP 409, type `invalid_request_error`, code `idempotency_key_in_use`, which `stripe@23.2.0` raises as `StripeAPIError`. That was already read as unknown, because the SDK raises its invalid-request error for 400 and 404 only. The new guard covers 400 with those codes and a change in the SDK.

Added: gateway unit tests and `stripe-conflict.int-spec.ts` (create and refund answered 409 through the SDK's HTTP layer, then the replay).

## For the owner (not decided here)

- Card minimum of about 0.50 USD: nothing stops a smaller card order before it is placed.
- Stripe books fees in the settlement currency. Every card capture in another currency opens `FEE_CURRENCY_MISMATCH` and posts no fee.
- A refund can fail minutes after succeeding (D-030). Only the webhook tells the platform.
- YER is offered by the test account. It was unsupported during this run; T-PAYMENT-010 added it at the merge (staging only, D-174).

## Checks

Final code, Node 24, PostgreSQL 18, Redis 8, SeaweedFS:

- lint, format, typecheck, rules, build: pass. `openapi:export` no diff, `openapi:lint` pass, `db:drift` clean (test database).
- Unit 1,019 passed, 17 skipped (the live suite, no key). API e2e 18.
- Full integration 2,085 passed, 5 skipped (2 files: live push and live Stripe). After it only the two live test files changed.
- Live, real Stripe: unit 17, integration 3.
- Not run: browser suites, Flutter (no screen or API contract changed).

## Test objects left on the account

23 Checkout sessions (none open), 27 test PaymentIntents and charges, 20 refunds, their events. No webhook endpoint, no setting changed.

## Repeating it

[integrations.md](../integrations.md), "Stripe test mode". Findings: ADR-0036, last addendum.
