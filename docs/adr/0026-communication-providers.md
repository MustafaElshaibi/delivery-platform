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
- Not built: Vonage, httpSMS and WhatsApp adapters, per-market and per-operator routes, health and cost statistics.

## Transactional email (third slice, session 44, T-NOTIFY-004)

- Email is a channel of the same router. `TransactionalEmail` is the port for emails that are not codes; codes keep going through `MessageRouter`. Adapters receive a template, never ready text, and render it with the platform branding (Arabic then English, because no language preference is stored).
- The `smtp` adapter (Nodemailer) takes its settings from the provider's encrypted credentials (`host`, `port`, `username`, `password`, `from`). With **no EMAIL route configured**, `SMTP_URL` and `EMAIL_FROM` are used (Mailpit in development), ahead of the development adapter. No production provider is chosen or required.
- Production requires TLS, refuses a mail catcher address in `SMTP_URL`, and keeps refusing the development adapter.
- **Retries differ from SMS.** When every provider answered RETRYABLE (definitely not sent), email throws and the queue retries with its backoff (8 attempts, about 4 minutes). A retried code is a new code. UNKNOWN and REJECTED are never retried. No provider at all ends at once.
- A redelivery sends nothing once a delivery attempt for that outbox message is ACCEPTED or UNKNOWN. A crash between sending and recording can duplicate one email.
- An invitation token and a former email address cross the outbox encrypted, with a key derived from `OTP_HMAC_SECRET`. Rotating that secret makes unsent invitation emails fail; the token returned to the inviter still works.
- Limits: when all retries are spent, nothing resends the email (re-invite or ask for a new code), and a code challenge stays `SENDING` until it expires. Failed-job tooling is T-NOTIFY-006.

## Vonage, httpSMS, operator and market chains, health, test send (fourth slice, session 45)

- **Adapters** use plain HTTPS, no SDK, checked against the providers' documentation on 2026-12-07. Vonage (`POST rest.nexmo.com/sms/json`) answers 200 with a status per message part: 0 accepted; 1, 9, 10 retryable; 5, a partial failure or an unreadable answer unknown; others rejected. httpSMS (`POST api.httpsms.com/v1/messages/send`) answers 200 once the message is **queued for an Android phone**: the chain stops there although the phone may be offline or throttled (10 messages a minute by default), so a code can arrive late or never. Neither has sent a real message.
- **One chain per message**, the most specific that has an enabled provider: operator, market, country, default. Chains are not concatenated.
- **Operators** are administrator data (country plus national number prefixes, longest wins); none are built in. A ported number keeps its prefix (D-019: "operator where reliable").
- **Market chains** apply only when the number's country has exactly one market, because no message carries a market. With two markets in a country they are ignored and the country chain is used; readiness follows the same rule. Carrying a market on verification requests would need an identity API change.
- **Health** is computed from the delivery attempts of the last 24 hours, test sends included. It informs administrators; routing does not react to it. "Accepted" is not "delivered": no delivery receipts are read.
- **Test send** goes through one named provider (enabled or not) with a throwaway code, needs step-up, and is limited using the audit rows as the counter. The audit keeps a masked number; neither number nor code is stored elsewhere or returned.
- Still not built: WhatsApp authentication templates, cost tracking, delivery receipts.
