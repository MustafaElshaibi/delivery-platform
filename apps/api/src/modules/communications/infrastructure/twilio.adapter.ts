import { Inject, Injectable, Optional } from '@nestjs/common';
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
import { readPrice } from '../domain/price.js';
import { hmac, messageId, sameText } from './signatures.js';
import { smsText, postToProvider } from './sms-http.js';

/** Overridden only by tests (a local stub). Never configurable from the environment or the API. */
export const TWILIO_BASE_URL = Symbol('TWILIO_BASE_URL');

/** Message `status` values of Twilio's OpenAPI specification (`message_enum_status`). */
const STATES: Record<string, DeliveryState> = {
  accepted: 'ACCEPTED',
  scheduled: 'ACCEPTED',
  queued: 'ACCEPTED',
  sending: 'ACCEPTED',
  sent: 'ACCEPTED',
  delivered: 'DELIVERED',
  read: 'DELIVERED',
  undelivered: 'FAILED',
  failed: 'FAILED',
  canceled: 'FAILED',
};

/** The URL as given to Twilio, and with the default port written out or left out. */
function urlForms(url: string): string[] {
  const match = /^https?:\/\/[^/]+?(:\d+)?(?=\/)/.exec(url);
  if (!match || match[1]) return [url];
  const port = url.startsWith('https') ? ':443' : ':80';
  return [url, `${match[0]}${port}${url.slice(match[0].length)}`];
}

/**
 * `X-Twilio-Signature`, as in Twilio's official SDK (twilio-node 6.x, `src/webhooks/webhooks.ts`):
 * base64 HMAC, keyed with the account's auth token, of the URL followed by every POST parameter
 * name and value in name order (repeated values once each, sorted). HMAC-SHA1, or HMAC-SHA256
 * when `X-Twilio-Webhooks-Signature-Settings` says so. Twilio signs no timestamp, so there is no
 * replay window; a repeated receipt changes nothing.
 */
function readTwilioReceipt(
  request: ReceiptRequest,
  credentials: Record<string, string>,
): Receipt[] | null {
  const signature = request.header('x-twilio-signature');
  const token = credentials['authToken'];
  if (!signature || !token) return null;
  const settings = request.header('x-twilio-webhooks-signature-settings') ?? '';
  const named = /(?:^|,)\s*algorithm\s*=\s*([^,\s]+)/.exec(settings)?.[1] ?? 'HMAC_SHA1';
  const algorithm = { HMAC_SHA1: 'sha1', HMAC_SHA256: 'sha256' }[named.toUpperCase()];
  if (!algorithm) return null;
  const form = new URLSearchParams(request.rawBody.toString('utf8'));
  const data = [...new Set(form.keys())]
    .sort()
    .map((key) => [...new Set(form.getAll(key))].sort().map((value) => key + value))
    .flat()
    .join('');
  const signed = urlForms(request.url).some((url) =>
    sameText(signature, hmac(algorithm, token, url + data, 'base64')),
  );
  if (!signed) return null;
  const id = messageId(form.get('MessageSid'));
  const status = form.get('MessageStatus');
  if (!id || !status) return [];
  return [{ providerMessageId: id, state: STATES[status] ?? 'UNKNOWN' }];
}

/**
 * Twilio Programmable Messaging (D-019). Response bodies are never logged or stored: they can
 * echo the message. Only Twilio's numeric error code, message SID and price are read.
 *
 * Sources (read 2026-12-22):
 * - `StatusCallback`, `sid`, `price`, `price_unit`, status values: twilio/twilio-oai,
 *   `spec/json/twilio_api_v2010.json`.
 * - Signature: twilio/twilio-node, `src/webhooks/webhooks.ts`.
 * - Callback parameters `MessageSid`, `MessageStatus`:
 *   https://www.twilio.com/docs/messaging/guides/track-outbound-message-status (read through web
 *   search only; the site itself could not be opened).
 */
@Injectable()
export class TwilioAdapter implements ProviderAdapter {
  readonly key = 'twilio';
  readonly developmentOnly = false;
  readonly channels = ['SMS'] as const;
  readonly credentialFields = ['accountSid', 'authToken', 'from'] as const;
  readonly receipts: ReceiptSupport = { read: readTwilioReceipt };

  constructor(
    @Optional() @Inject(TWILIO_BASE_URL) private readonly baseUrl = 'https://api.twilio.com',
  ) {}

  async send(
    message: OutboundMessage,
    credentials?: Record<string, string>,
    options?: SendOptions,
  ): Promise<ProviderResult> {
    if ('template' in message) return { outcome: 'REJECTED', errorClass: 'CHANNEL_NOT_SUPPORTED' };
    const { accountSid, authToken, from } = credentials ?? {};
    if (!accountSid || !authToken || !from) {
      return { outcome: 'REJECTED', errorClass: 'NO_CREDENTIALS' };
    }
    const response = await postToProvider(
      `${this.baseUrl}/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
      {
        headers: {
          authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
        },
        // A sender starting with MG is a Messaging Service, anything else a number or sender ID.
        body: new URLSearchParams({
          To: message.target,
          [from.startsWith('MG') ? 'MessagingServiceSid' : 'From']: from,
          Body: smsText(message),
          ...(options?.receiptUrl ? { StatusCallback: options.receiptUrl } : {}),
        }),
      },
    );
    if (!(response instanceof Response)) return response;
    if (response.ok) {
      const sent = (await response.json().catch(() => null)) as {
        sid?: unknown;
        price?: unknown;
        price_unit?: unknown;
      } | null;
      return {
        outcome: 'ACCEPTED',
        providerMessageId: messageId(sent?.sid),
        price: readPrice(sent?.price, sent?.price_unit),
      };
    }
    const body = (await response.json().catch(() => ({}))) as { code?: unknown };
    const errorClass = `HTTP_${response.status}${typeof body.code === 'number' ? `_${body.code}` : ''}`;
    if (response.status === 429) return { outcome: 'RETRYABLE', errorClass };
    return { outcome: response.status < 500 ? 'REJECTED' : 'UNKNOWN', errorClass };
  }
}
