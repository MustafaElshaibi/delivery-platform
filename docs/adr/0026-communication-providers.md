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

## Consequences and limits

- A single provider that is briefly throttled now fails that code instead of being retried by the queue.
- No real provider exists yet, so production OTP is still impossible.
- Not built: admin API and page, encrypted credentials (column reserved), adapters (Twilio, Vonage, httpSMS, WhatsApp, email), per-market and per-operator routes, health and cost statistics.
- Market readiness still reads `OTP_PROVIDER`. It must switch to "an enabled non-development route covers the market's country" together with the first real adapter.
