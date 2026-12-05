# ADR-0026: Communication provider routing

- Status: accepted (2026-12-05, T-NOTIFY-007 first slice)
- Decision source: D-019 (sessions 15 and 28)

## Context

One `OtpSender` was chosen by an environment variable. A provider error was retried by the queue, and each retry made a **new** code, so a late first message carried a dead one.

## Decision

- A `communications` module owns `message_providers`, `message_routes` and `message_delivery_attempts`. Identity calls it through `communications.public.ts`; it imports no business module.
- An adapter returns ACCEPTED, REJECTED, RETRYABLE or UNKNOWN. The router walks the chain **in one pass with one code**: REJECTED and RETRYABLE move on; ACCEPTED and UNKNOWN (timeout, or an adapter that throws) stop.
- The challenge ends as SENT, UNKNOWN or FAILED and the queue does not retry any of them. The user asks for a new code. An UNKNOWN code stays valid, because it may still arrive.
- Provider problems never throw. Database errors do, and a crash mid-send still produces a new code on redelivery; the code is never stored.
- Routes are chosen by channel and the phone number's country; a country chain replaces the default one.
- Development adapters are refused in production by the router, not only by environment validation.
- With **no route configured** for a channel and `OTP_PROVIDER=dev`, the development adapter is used.

## Administration and Twilio (second slice)

- `/admin/communications` and the admin Messaging page, permission `communications.manage` (SUPER_ADMIN). Credentials are write-only, encrypted with `COMMUNICATION_CREDENTIALS_KEY` (optional; without it none can be saved) and never audited. Every change is audited.
- Twilio sends SMS over its REST API with no SDK. Tests use a local stub only; no real message has ever been sent.
- Market readiness now asks whether an SMS chain reaches the market's country; this replaces the `OTP_PROVIDER` check.
- Not built: step-up authentication before changing credentials (T-AUTH-020) and a test-send button.

## Consequences and limits

- A single provider that is briefly throttled now fails that code instead of being retried by the queue.
- Production OTP still needs a provider account, a configured chain and real delivery tests on Yemeni networks (D-019).
- Not built: Vonage, httpSMS, WhatsApp and email adapters, per-market and per-operator routes, health and cost statistics.
