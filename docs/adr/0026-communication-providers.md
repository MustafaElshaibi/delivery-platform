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
- **Market chains** apply only when the number's country has exactly one market, because no message carries a market (changed by the amendment below). With two markets in a country they are ignored and the country chain is used; readiness follows the same rule. Carrying a market on verification requests would need an identity API change.
- **Health** is computed from the delivery attempts of the last 24 hours, test sends included. It informs administrators; routing does not react to it. "Accepted" is not "delivered": no delivery receipts are read.
- **Test send** goes through one named provider (enabled or not) with a throwaway code, needs step-up, and is limited using the audit rows as the counter. The audit keeps a masked number; neither number nor code is stored elsewhere or returned.
- Still not built at the time: WhatsApp authentication templates, cost tracking, delivery receipts.

## Delivery receipts, WhatsApp, cost (fifth slice, T-NOTIFY-007)

### Sources (read 2026-12-22)

Twilio's, Vonage's and Meta's documentation sites could not be opened from the build session; where a fact rests on a documentation page it was read through web search results only and is marked so.

| Fact | Source |
| --- | --- |
| Twilio `StatusCallback`, `sid`, `price`, `price_unit`, status values | github.com/twilio/twilio-oai, `spec/json/twilio_api_v2010.json` |
| Twilio signature (and its test vector) | github.com/twilio/twilio-node, `src/webhooks/webhooks.ts`, `spec/validation.spec.js` |
| Twilio `MessageSid`, `MessageStatus` | twilio.com/docs/messaging/guides/track-outbound-message-status (search only) |
| Vonage signature (and test vectors) | npm `@vonage/sms` 1.26.0, github.com/Vonage/vonage-ruby-sdk `signature.rb`, vonage-php-sdk-core `test/Client/SignatureTest.php` |
| Vonage receipt fields, statuses, `callback`, `message-price` | npm `@vonage/sms` types, vonage-dotnet-sdk `Messaging/DeliveryReceipt.cs`, vonage-php-sdk-core `SMS/` |
| httpSMS webhook token, events, send answer | github.com/NdoleStudio/httpsms, `api/pkg/services/webhook_service.go`, `events/`, `handlers/` |
| WhatsApp send request and answer | github.com/facebook/openapi, `business-messaging-api_v23.0.yaml` |
| WhatsApp webhook signature and check | github.com/WhatsApp/WhatsApp-Nodejs-SDK, `src/utils.ts`, `src/api/webhooks.ts` |
| Authentication template components | developers.facebook.com, "Copy code authentication templates" (search only) |

### Decisions

- One receipt URL per provider account, under `COMMUNICATION_RECEIPT_BASE_URL`. The signature is checked against that address, never against the request's Host header. Unset: no callback is requested and every receipt is refused.
- States are `UNKNOWN` < `ACCEPTED` < `DELIVERED` or `FAILED`; the last two are final. A receipt only writes its own table: no challenge, no resend, no fallback, no switch.
- Only a SHA-256 of the provider's message id is stored: a WhatsApp message id encodes the recipient's number.
- **WhatsApp** is a channel of its own (`WHATSAPP`) that carries phone codes, so it sits in the phone (`SMS`) chains and shares their scopes and the one code. It is off until an account is added, enabled and put in a chain. Template name and language are account settings. Readiness still requires an **SMS** provider.
- **Cost** is what the provider reports: a send answer (Vonage `message-price`, Twilio `price`, usually empty when the message is created) or a receipt (Vonage). Vonage names no currency. httpSMS and WhatsApp report no amount. Missing is unknown. Nothing is converted or added across currencies.

### Limits

- **httpSMS's token does not cover the body**: it proves the sender holds the signing key, or a captured token that has not expired (10 minutes). The effect is limited to delivery statistics.
- **WhatsApp has no "no WhatsApp here" answer we could verify** (error 131026 has several causes and arrives later). A number without WhatsApp that Meta accepts gets no SMS for that code.
- Replay: Vonage receipts must carry a `timestamp` within 10 minutes (our choice); httpSMS tokens expire; Twilio and WhatsApp sign no time, and a repeat changes nothing.
- Vonage receipts need signed webhooks on the account, set to POST. A multi-part message is not matched to its receipts. A receipt for a message we did not send is kept as an unmatched row. Receipt rows are not removed by retention.
- No real message or receipt has been exchanged with any provider.

## SMS before WhatsApp (D-065, owner, 2026-12-22)

- `PUT /admin/communications/routes` refuses a phone chain that does not start with a provider able to send SMS (400 `SMS_FIRST_REQUIRED`), so a chain can neither start with, hold only, nor put before SMS a WhatsApp-only provider. An empty chain is allowed. The reason is the limit above: a number without WhatsApp may be accepted, and then nothing else is tried.
- **Routing at send time is unchanged.** Chains stored before the rule keep working as stored, including one that puts WhatsApp first, until someone saves them again.
- **Disabled SMS providers:** the router skips disabled providers. A chain whose SMS providers are all disabled but that still has an enabled WhatsApp provider is still the chosen chain and sends by WhatsApp only; it does not fall back to a less specific chain. The rule is about the saved order, not about which accounts are enabled. To avoid this, save the chain again with an enabled SMS provider, or disable the WhatsApp account too.

## Amendment: a message may name its market (2026-12-23, T-NOTIFY-007)

- A message has an optional `marketId`. It only chooses the chain and the template. The router keeps it when it is an ACTIVE market and, for a phone, one of the phone's country; otherwise routing is as before (the country's market when it has exactly one). Email has no country, so there it only chooses templates.
- Where it comes from: the merchant's market for invitation emails and `ACCEPT_INVITATION` codes (the latter in the outbox payload); otherwise the market of the user's default address, which the worker asks identity's `RecipientMarkets` registry for (customers answers it). No client field was added and nothing is read from the request. The lookup runs in the worker, so a code request answers the same for every identifier.
- Not covered: registration and other users without a default address bound to a market (couriers, staff, merchant members). The admin test send names no market. No market is stored on delivery attempts: health and cost are per provider.
- Market readiness is unchanged: in a country with several markets it does not count a market chain, because a registration code cannot use it.

