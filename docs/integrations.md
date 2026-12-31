# External integrations and notifications

> **Status:** adapters exist for some providers, but **none is verified for production** and no commercial account is in use (details below). This covers the prompt's `integrations.md` and `notifications.md`. Sources: plan §15.4, §16, §17, §23.3; TR-B02, TR-B03, TR-B04.

## Principles

- Every provider sits behind a port (interface) owned by the consuming module. SDKs appear only in `infrastructure/` adapters.
- **Development and sandbox adapters** (`Fake*`, `Dev*`) are explicitly named. They are selected by configuration and are refused or left unused in `production`.
- **Calls:**
  - Every call has a timeout (default 5 s), bounded retries for transient errors only, and an idempotency key where the provider supports one.
  - No provider call happens inside a database transaction.
  - Calls run from worker jobs that the outbox triggers.
- **A provider failure never invalidates a committed business change** (plan §17.3, §23.3).

## Adapters in the code

| Capability | Adapters | State |
|---|---|---|
| SMS / OTP | Twilio, Vonage, httpSMS, development adapter | Provider chains, health and test send in the admin console. Not tested on Yemeni networks (D-019). No WhatsApp adapter |
| Email | SMTP through Nodemailer (Mailpit locally) | Account and invitation email. The production SMTP service is not chosen |
| Push | Firebase Cloud Messaging | Inert without credentials. The Android apps register tokens when built with Firebase settings ([ADR-0051](adr/0051-mobile-push.md)). Not tried with a real project |
| Online payment | `fake-sandbox`, Stripe (test mode) | Test environment only (D-018a) |
| Payout | `fake-sandbox-payout` | Refused in production; no real adapter |
| Maps | Our own tiles, OSRM (routes, travel time), Photon (search, reverse lookup), test adapter | Off by default. OSRM tried with a real container; Photon only against a stand-in ([ADR-0053](adr/0053-own-vector-map-routing-and-live-map.md)) |
| Object storage | S3 protocol; SeaweedFS in development and the VPS files ([ADR-0022](adr/0022-object-storage.md)) | Built |

## Stripe test mode: repeating the live run

The live suites use a real Stripe **test** account. They are skipped without `STRIPE_TEST_SECRET_KEY`, CI never sets it, and a skipped run must be reported as skipped. No real money moves; they leave small test sessions, payments and refunds with random ids on the account. Nothing creates a webhook endpoint or changes an account setting.

```sh
# The key of a test account (sk_test_…), set for this command only. Never write it to a file.
STRIPE_TEST_SECRET_KEY=sk_test_... pnpm --filter @dp/api test:unit stripe-live
# Real Stripe events through our webhook route; needs pnpm infra:up and pnpm db:migrate:test.
STRIPE_TEST_SECRET_KEY=sk_test_... pnpm --filter @dp/api test:integration stripe-live-webhooks
```

- **Behind a proxy:** the suites follow `HTTPS_PROXY` (trust its CA with `NODE_EXTRA_CA_CERTS`). Only the test client does; the application's SDK client is unchanged.
- **A proxy that adds the key itself** (a cloud machine whose secrets are injected per host) takes a placeholder such as `sk_test_placeholder_not_a_key`.
- **Only `api.stripe.com` is needed.** The hosted page is not exercised: that needs a browser with access to `checkout.stripe.com` and Stripe's script hosts.
- **Webhooks:** the events are read from the events API and signed locally with a made-up `whsec_` secret. When a real endpoint is added for an environment, choose the API version of the pinned SDK (`2026-11-18.endive` for `stripe@23.2.0`), and subscribe to `checkout.session.completed`, `checkout.session.expired`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`, `refund.created`, `refund.updated`, `refund.failed` and `charge.refund.updated`.

Results of the first run are in [ADR-0036](adr/0036-payment-aggregate-and-lifecycle.md), "Addendum: first live test-mode run".

## Provider research status (Yemen)

Nothing below is verified for production. Research tasks are T-INT-001 to T-INT-003.

| Capability | Candidates found (unverified) | Key risks | Decision |
|---|---|---|---|
| Online payment | Local mobile wallets (e.g. ONE Cash, Cash Wallet, Shamil Money, Yemen Post wallet; also Jaib, Floosak, Kuraimi to be checked). These were found as consumer and merchant QR/phone payment apps. **No public developer API with signed webhooks has been confirmed.** | Merchant account requirements, webhook support, refunds, settlement reports, and the split currency regime (TR-B01) | D-018: cash-only at launch |
| SMS / OTP | International aggregators claim Yemen routes, with vendor-reported delivery of about 80–87%. Two-way SMS and short codes are generally unavailable. | Deliverability per operator (Yemen Mobile, Sabafon, YOU); cost | D-019: pilot at least 2 aggregators |
| Push | Firebase Cloud Messaging (Android, and iOS via APNs) | Device and Play Services availability; push is never the source of truth | Adapter built in T-NOTIFY-003 ([ADR-0039](adr/0039-push-notifications-and-device-tokens.md)); inert until `FIREBASE_SERVICE_ACCOUNT_JSON` is set. Firebase project and device tests are owner production gates |
| Email | Any SMTP service (Nodemailer adapter; Mailpit locally) | Deliverability; the production SMTP or API provider needs a choice | Later |
| Maps / geocoding / routing | Google Maps Platform or Mapbox (plan §3); OSM-based options are possible | Address quality in the launch city, cost, licence terms for storing results | D-020: straight-line distance in the MVP |
| Object storage | Any S3-compatible service | Region and data residency; cost | SeaweedFS for the VPS topologies (ADR-0022) |

Research sources consulted on 2026-11-24 are cited in [`technical-review.md`](technical-review.md) (TR-B01 to TR-B03).

## Notification pipeline (ADR-0015, ADR-0039)

```text
Business event (outbox) → worker consumer → notification policy (which events, for whom)
  → notifications row (in-app, always persisted first)
  → push_deliveries per notification and device → push job (retries, failed jobs)
Verification codes and account email → message router → provider chain → message_delivery_attempts
```

A store that has not answered an order gets an in-app reminder in the merchant web portal (`ORDER_AWAITING_ANSWER`, T-ORDER-016). There is no push for the merchant web and no SMS yet (D-116).

User preferences, quiet hours and order updates by SMS or email are not built.

| Rule | Source |
|---|---|
| In-app notifications are persisted before any external send | plan §17.3 |
| Templates are versioned, with ID and locale (`ar` default, `en`) and declared variables | plan §17.3 |
| No full address, OTP or payment data in push or lock-screen text | plan §17.3 |
| OTP codes are never logged or stored in plain text | plan §17.3, §20.3 |
| Marketing messages respect opt-in. Transactional messages are always sent. | plan §17.3 |
| A failed push or email leaves the order unchanged, and its retry is visible in the DLQ tooling | plan §21.2 #8, §25 |

## Failure plans (plan §23.3)

| Dependency down | Effect | Recovery |
|---|---|---|
| Redis | Outbox rows accumulate in PostgreSQL. No jobs run, and realtime stops. The API keeps accepting orders. | The relay drains the backlog when Redis returns. Alert on outbox age. |
| Email / SMS / Push | Push and email that were not sent are retried with backoff, then kept as failed jobs; a verification code by SMS tries the next provider of the chain and is not retried | Retry failed jobs from the admin page. The in-app record still exists. |
| Payment provider | Payments stay `PENDING` | Reconciliation job polls the provider. Finance sees stuck payments. |
| Maps | Couriers use the address text, landmark and phone | Zone/service-area fees continue; road-distance fees require verified routing (D-020) |
| PostgreSQL | The API returns 503 and readiness fails | See the restore runbook (T-OPS-004) |
| Socket.IO | Clients resync over REST | – |
