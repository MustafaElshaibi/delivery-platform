# ADR-0031: Payment provider port and fake sandbox

- Status: accepted for T-PAYMENT-002 (2026-12-09)
- Source: plan §15.1, D-018a

## Decision

The payments module defines a provider-independent `PaymentProvider` with explicit capability flags. Initiate, authorize, capture, status, void, refund, webhook verification and reconciliation are separate operations. Full and partial refund and settlement information have distinct capability flags. An unsupported operation returns `UNSUPPORTED`.

Every mutating request carries the platform's payment attempt ID and the derived `payment-attempt:<id>` idempotency key. A retry must keep the same payload and key. A timeout returns `UNKNOWN`; callers must query status or reconcile before attempting a new provider or operation. These rules do not create or change payment lifecycle transitions.

`FakeSandboxPaymentAdapter` is a deterministic in-process fixture with success, decline, timeout-then-success and unresolved-unknown scenarios. It has no network access or durable state. It is available only when `PAYMENT_PROVIDER=fake-sandbox` outside production. Environment validation and the adapter independently refuse it in production. The DI token resolves to null when electronic payments are disabled. This port does not yet initiate actual payment operations; persistence, registry administration, webhooks, refunds and real adapters belong to later tasks.

## Consequences

The fake cannot be used to test process restart recovery, real signatures or settlement. A later task must persist attempts before external calls and use a real provider for production. No real money may be routed to this adapter.
