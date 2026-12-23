import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  DeliveryState,
  OutboundMessage,
  ProviderAdapter,
  ProviderResult,
  Receipt,
  ReceiptRequest,
  ReceiptSupport,
} from '../domain/delivery.js';
import { asObject, hmac, jsonObject, messageId, sameText } from './signatures.js';
import { smsText, httpFailure, postToProvider } from './sms-http.js';

/** Overridden only by tests (a local stub). Never configurable from the environment or the API. */
export const HTTPSMS_BASE_URL = Symbol('HTTPSMS_BASE_URL');

/** Clock difference allowed on the token's `exp`, `nbf` and `iat`. */
const SKEW_SECONDS = 60;

/**
 * httpSMS signs a webhook with `Authorization: Bearer <JWT>` (NdoleStudio/httpsms,
 * `api/pkg/services/webhook_service.go`, `getAuthToken`): HS256 with the webhook's signing key,
 * issuer `api.httpsms.com`, audience the webhook URL, valid for ten minutes. The token does NOT
 * cover the body: it proves that the sender holds the key or a token not yet expired.
 */
function authentic(token: string | undefined, key: string, url: string, now: Date): boolean {
  const [head, claims, signature, ...rest] = (token ?? '').split('.');
  if (!head || !claims || !signature || rest.length > 0) return false;
  if (!sameText(signature, hmac('sha256', key, `${head}.${claims}`, 'base64url'))) return false;
  const decode = (part: string) => jsonObject(Buffer.from(part, 'base64url').toString('utf8'));
  const header = decode(head);
  const body = decode(claims);
  if (header?.['alg'] !== 'HS256' || !body) return false;
  const audience = Array.isArray(body['aud']) ? body['aud'] : [body['aud']];
  const seconds = now.getTime() / 1000;
  const within = (claim: unknown, ok: (value: number) => boolean) =>
    typeof claim === 'number' && ok(claim);
  return (
    body['iss'] === 'api.httpsms.com' &&
    audience.includes(url) &&
    within(body['exp'], (exp) => seconds <= exp + SKEW_SECONDS) &&
    within(body['nbf'], (nbf) => seconds >= nbf - SKEW_SECONDS) &&
    within(body['iat'], (iat) => seconds >= iat - SKEW_SECONDS)
  );
}

/**
 * The webhook body is a CloudEvent (`api/pkg/events/message_*_event.go`). Its data holds the text
 * (with the code) and both numbers: only the identifier and the event type are read.
 */
function readHttpSmsReceipt(
  request: ReceiptRequest,
  credentials: Record<string, string>,
): Receipt[] | null {
  const key = credentials['webhookSigningKey'];
  const bearer = /^Bearer (.+)$/.exec(request.header('authorization') ?? '')?.[1];
  if (!key || !authentic(bearer, key, request.url, request.now)) return null;
  const event = jsonObject(request.rawBody.toString('utf8'));
  const data = asObject(event?.['data']);
  let state: DeliveryState;
  let id: unknown = data?.['id'];
  switch (event?.['type']) {
    case 'message.phone.sent':
      state = 'ACCEPTED';
      break;
    case 'message.phone.delivered':
      state = 'DELIVERED';
      break;
    case 'message.send.failed':
      state = 'FAILED';
      break;
    case 'message.send.expired':
      // Not final: the server tries the phone again.
      if (data?.['is_final'] !== true) return [];
      state = 'FAILED';
      id = data['message_id'];
      break;
    default:
      return [];
  }
  const providerMessageId = messageId(id);
  return providerMessageId ? [{ providerMessageId, state }] : [];
}

/**
 * httpSMS (D-019), https://docs.httpsms.com: an Android phone sends the SMS. HTTP 200 only means
 * the message is queued for that phone, which may be offline or throttled; the chain stops there.
 * The answer echoes the text with the code: only `data.id` is read from it, nothing is logged.
 *
 * Sources (read 2026-12-22): NdoleStudio/httpsms on GitHub: `api/pkg/handlers/message_handler.go`
 * and `handler.go` (answer), `entities/message.go`, `services/webhook_service.go`, `events/`.
 * Receipts need a webhook set up in httpSMS with this provider's receipt URL, a signing key and
 * the events above. No price is reported.
 */
@Injectable()
export class HttpSmsAdapter implements ProviderAdapter {
  readonly key = 'httpsms';
  readonly developmentOnly = false;
  readonly channels = ['SMS'] as const;
  readonly credentialFields = ['apiKey', 'from'] as const;
  readonly optionalCredentialFields = ['webhookSigningKey'] as const;
  readonly receipts: ReceiptSupport = { read: readHttpSmsReceipt };

  constructor(
    @Optional() @Inject(HTTPSMS_BASE_URL) private readonly baseUrl = 'https://api.httpsms.com',
  ) {}

  async send(
    message: OutboundMessage,
    credentials?: Record<string, string>,
  ): Promise<ProviderResult> {
    if ('template' in message) return { outcome: 'REJECTED', errorClass: 'CHANNEL_NOT_SUPPORTED' };
    const { apiKey, from } = credentials ?? {};
    if (!apiKey || !from) return { outcome: 'REJECTED', errorClass: 'NO_CREDENTIALS' };
    const response = await postToProvider(`${this.baseUrl}/v1/messages/send`, {
      headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        from,
        to: message.target,
        content: smsText(message),
        request_id: message.referenceId,
      }),
    });
    if (!(response instanceof Response)) return response;
    if (!response.ok) {
      await response.body?.cancel();
      return httpFailure(response.status);
    }
    const queued = (await response.json().catch(() => null)) as { data?: { id?: unknown } } | null;
    return { outcome: 'ACCEPTED', providerMessageId: messageId(queued?.data?.id) };
  }
}
