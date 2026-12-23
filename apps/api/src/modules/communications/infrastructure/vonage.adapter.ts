import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type {
  DeliveryState,
  OutboundMessage,
  ProviderAdapter,
  ProviderResult,
  Receipt,
  ReceiptRequest,
  ReceiptSupport,
  SendOptions,
} from '../domain/delivery.js';
import { readPrice, sumPrices } from '../domain/price.js';
import { hmac, jsonObject, messageId, sameText } from './signatures.js';
import { smsText, httpFailure, postToProvider } from './sms-http.js';

/** Overridden only by tests (a local stub). Never configurable from the environment or the API. */
export const VONAGE_BASE_URL = Symbol('VONAGE_BASE_URL');

/** Throttled, out of credit, too many connections: not sent, could work later. */
const RETRYABLE_STATUS = new Set(['1', '9', '10']);
/** Vonage "internal error": no verdict on the message. */
const UNKNOWN_STATUS = new Set(['5']);

/** `status` values of a delivery receipt (Vonage .NET SDK `DlrStatus`, PHP `DeliveryReceipt`). */
const STATES: Record<string, DeliveryState> = {
  accepted: 'ACCEPTED',
  buffered: 'ACCEPTED',
  delivered: 'DELIVERED',
  expired: 'FAILED',
  failed: 'FAILED',
  rejected: 'FAILED',
};

/** How far the signed `timestamp` may be from our clock. Our choice; Vonage names no window. */
export const VONAGE_RECEIPT_WINDOW_SECONDS = 600;

/** Body parameters as signed: a JSON object of scalars, or a form. Null: neither. */
function parameters(rawBody: Buffer): Map<string, string> | null {
  const text = rawBody.toString('utf8');
  if (!text.trimStart().startsWith('{')) return new Map(new URLSearchParams(text));
  const body = jsonObject(text);
  if (!body) return null;
  const entries = Object.entries(body);
  if (entries.some(([, v]) => typeof v !== 'string' && typeof v !== 'number')) return null;
  return new Map(entries.map(([k, v]) => [k, String(v)]));
}

/**
 * Signed webhooks of the SMS API, as in Vonage's official SDKs (`@vonage/sms` 1.26
 * `verifySignature`, vonage-ruby-sdk `signature.rb`): every parameter but `sig`, in name order, as
 * `&name=value` with `&` and `=` in values replaced by `_`; then `md5hash` (MD5 with the secret
 * appended) or an HMAC (md5, sha1, sha256, sha512) keyed with the signature secret, in hex.
 */
export function vonageSignature(
  params: ReadonlyMap<string, string>,
  secret: string,
  method: string,
): string | null {
  const signed = [...params.keys()]
    .filter((key) => key !== 'sig')
    .sort()
    .map((key) => `&${key}=${(params.get(key) as string).replace(/[&=]/g, '_')}`)
    .join('');
  if (method === 'md5hash') return createHash('md5').update(`${signed}${secret}`).digest('hex');
  if (!['md5', 'sha1', 'sha256', 'sha512'].includes(method)) return null;
  return hmac(method, secret, signed, 'hex');
}

/**
 * Only POST (form or JSON) is accepted: a GET receipt would put the phone number in access logs.
 * The receipt names no currency, so the price keeps none.
 */
function readVonageReceipt(
  request: ReceiptRequest,
  credentials: Record<string, string>,
): Receipt[] | null {
  const { apiKey, signatureSecret, signatureMethod } = credentials;
  const params = parameters(request.rawBody);
  const signature = params?.get('sig');
  if (!params || !signature || !signatureSecret || !signatureMethod) return null;
  const expected = vonageSignature(params, signatureSecret, signatureMethod);
  if (!expected || !sameText(signature.toLowerCase(), expected)) return null;
  // Signed with the other values; without it a captured receipt could be replayed for ever.
  const age = request.now.getTime() / 1000 - Number(params.get('timestamp'));
  if (!(Math.abs(age) <= VONAGE_RECEIPT_WINDOW_SECONDS)) return null;
  if (params.has('api-key') && params.get('api-key') !== apiKey) return null;
  const id = messageId(params.get('messageId'));
  const status = params.get('status');
  if (!id || !status) return [];
  return [
    {
      providerMessageId: id,
      state: STATES[status] ?? 'UNKNOWN',
      price: readPrice(params.get('price')),
    },
  ];
}

/**
 * Vonage SMS API (D-019), https://developer.vonage.com/en/api/sms. It answers HTTP 200 with one
 * status per message part; "0" means accepted, not delivered. Bodies are never logged or stored.
 *
 * Sources (read 2026-12-22): `callback`, `status-report-req`, `message-id`, `message-price` and the
 * receipt fields from Vonage's official SDKs (`@vonage/sms` 1.26 types, vonage-php-sdk-core
 * `OutboundMessage.php` and `SMS/Webhook/DeliveryReceipt.php`, vonage-dotnet-sdk
 * `Messaging/DeliveryReceipt.cs`); signature as above.
 */
@Injectable()
export class VonageAdapter implements ProviderAdapter {
  readonly key = 'vonage';
  readonly developmentOnly = false;
  readonly channels = ['SMS'] as const;
  readonly credentialFields = ['apiKey', 'apiSecret', 'from'] as const;
  readonly optionalCredentialFields = ['signatureSecret', 'signatureMethod'] as const;
  readonly receipts: ReceiptSupport = { read: readVonageReceipt };

  constructor(
    @Optional() @Inject(VONAGE_BASE_URL) private readonly baseUrl = 'https://rest.nexmo.com',
  ) {}

  async send(
    message: OutboundMessage,
    credentials?: Record<string, string>,
    options?: SendOptions,
  ): Promise<ProviderResult> {
    if ('template' in message) return { outcome: 'REJECTED', errorClass: 'CHANNEL_NOT_SUPPORTED' };
    const { apiKey, apiSecret, from, signatureSecret } = credentials ?? {};
    if (!apiKey || !apiSecret || !from) {
      return { outcome: 'REJECTED', errorClass: 'NO_CREDENTIALS' };
    }
    const response = await postToProvider(`${this.baseUrl}/sms/json`, {
      headers: {
        authorization: `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')}`,
      },
      body: new URLSearchParams({
        from,
        to: message.target.replace(/^\+/, ''),
        text: smsText(message),
        type: 'unicode',
        // Only when its receipts could be verified.
        ...(options?.receiptUrl && signatureSecret
          ? { callback: options.receiptUrl, 'status-report-req': '1' }
          : {}),
      }),
    });
    if (!(response instanceof Response)) return response;
    if (!response.ok) return httpFailure(response.status);
    const body = (await response.json().catch(() => null)) as {
      messages?: Array<{ status?: unknown; 'message-id'?: unknown; 'message-price'?: unknown }>;
    } | null;
    const parts = body?.messages ?? [];
    const statuses = parts.map((m) => String(m.status));
    if (statuses.length === 0) return { outcome: 'UNKNOWN', errorClass: 'BAD_ANSWER' };
    const failed = statuses.find((s) => s !== '0');
    if (failed === undefined) {
      return {
        outcome: 'ACCEPTED',
        // A receipt is per part, so one part's receipt cannot speak for a longer message.
        providerMessageId: parts.length === 1 ? messageId(parts[0]?.['message-id']) : undefined,
        price: sumPrices(parts.map((m) => m['message-price'])),
      };
    }
    const errorClass = `VONAGE_${failed.replace(/\D/g, '').slice(0, 6)}`;
    // Part of the message went out: another provider must not send a second one.
    if (statuses.includes('0') || UNKNOWN_STATUS.has(failed)) {
      return { outcome: 'UNKNOWN', errorClass };
    }
    return { outcome: RETRYABLE_STATUS.has(failed) ? 'RETRYABLE' : 'REJECTED', errorClass };
  }
}
