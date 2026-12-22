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
import { httpFailure, postToProvider } from './sms-http.js';

/** Overridden only by tests (a local stub). Never configurable from the environment or the API. */
export const WHATSAPP_BASE_URL = Symbol('WHATSAPP_BASE_URL');

/** The version of Meta's published specification the request shape was read from. */
const API_VERSION = 'v23.0';

/** `statuses[].status` of the status webhook. */
const STATES: Record<string, DeliveryState> = {
  sent: 'ACCEPTED',
  delivered: 'DELIVERED',
  read: 'DELIVERED',
  failed: 'FAILED',
};

const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(asObject).filter((v) => v !== null) : [];

/**
 * `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body, keyed with the app secret>`
 * (WhatsApp/WhatsApp-Nodejs-SDK `src/utils.ts`, `src/api/webhooks.ts`). No timestamp is signed, and
 * Meta redelivers for a long time, so there is no replay window; a repeat changes nothing. One
 * app may serve several numbers, so only statuses of this account's number are taken. Statuses
 * carry the recipient's number, and the message id encodes it: neither is stored.
 */
function readWhatsAppReceipt(
  request: ReceiptRequest,
  credentials: Record<string, string>,
): Receipt[] | null {
  const { appSecret, phoneNumberId } = credentials;
  const signature = request.header('x-hub-signature-256');
  if (!appSecret || !signature) return null;
  if (!sameText(signature, `sha256=${hmac('sha256', appSecret, request.rawBody, 'hex')}`)) {
    return null;
  }
  const body = jsonObject(request.rawBody.toString('utf8'));
  return list(body?.['entry'])
    .flatMap((entry) => list(entry['changes']))
    .map((change) => asObject(change['value']))
    .filter((value) => asObject(value?.['metadata'])?.['phone_number_id'] === phoneNumberId)
    .flatMap((value) => list(value?.['statuses']))
    .flatMap((status) => {
      const id = messageId(status['id']);
      const state = STATES[String(status['status'])] ?? 'UNKNOWN';
      return id ? [{ providerMessageId: id, state }] : [];
    });
}

/** Meta's GET check of a callback URL: echo `hub.challenge` when the verify token matches. */
function handshake(
  query: Record<string, unknown>,
  credentials: Record<string, string>,
): string | null {
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];
  const expected = credentials['verifyToken'];
  if (!expected || typeof token !== 'string' || !sameText(token, expected)) return null;
  if (query['hub.mode'] !== 'subscribe' || typeof challenge !== 'string') return null;
  return /^[0-9A-Za-z_-]{1,200}$/.test(challenge) ? challenge : null;
}

/**
 * WhatsApp Business Cloud API, authentication templates only (D-019). The template and its
 * language are the account's settings; Meta writes the text. Nothing but the message id is read
 * from an answer.
 *
 * Sources (read 2026-12-22):
 * - `POST /{version}/{Phone-Number-ID}/messages`, Bearer token, `type: template`, `language`
 *   {`code`, `policy: deterministic`}, answer `messages[0].id`: facebook/openapi,
 *   `business-messaging-api_v23.0.yaml`.
 * - Authentication template components (the code as the body parameter and again as the parameter
 *   of the `url` button at index 0):
 *   https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/authentication-templates/copy-code-button-authentication-templates
 *   (read through web search only).
 * - Webhooks: as above.
 *
 * Not built: a "this number has no WhatsApp" answer. No source read documents one that is
 * definitive; error 131026 ("message undeliverable") has several causes and arrives as a later
 * status, which only marks the attempt failed. A number without WhatsApp that Meta accepts does
 * not fall back to SMS.
 */
@Injectable()
export class WhatsAppAdapter implements ProviderAdapter {
  readonly key = 'whatsapp';
  readonly developmentOnly = false;
  readonly channels = ['WHATSAPP'] as const;
  readonly credentialFields = [
    'accessToken',
    'phoneNumberId',
    'templateName',
    'templateLanguage',
  ] as const;
  readonly optionalCredentialFields = ['appSecret', 'verifyToken'] as const;
  readonly receipts: ReceiptSupport = { read: readWhatsAppReceipt, handshake };

  constructor(
    @Optional() @Inject(WHATSAPP_BASE_URL) private readonly baseUrl = 'https://graph.facebook.com',
  ) {}

  async send(
    message: OutboundMessage,
    credentials?: Record<string, string>,
  ): Promise<ProviderResult> {
    if (!('code' in message)) return { outcome: 'REJECTED', errorClass: 'CHANNEL_NOT_SUPPORTED' };
    const { accessToken, phoneNumberId, templateName, templateLanguage } = credentials ?? {};
    if (!accessToken || !phoneNumberId || !templateName || !templateLanguage) {
      return { outcome: 'REJECTED', errorClass: 'NO_CREDENTIALS' };
    }
    if (!/^[0-9]{1,32}$/.test(phoneNumberId)) {
      return { outcome: 'REJECTED', errorClass: 'BAD_PHONE_NUMBER_ID' };
    }
    const code = [{ type: 'text', text: message.code }];
    const response = await postToProvider(
      `${this.baseUrl}/${API_VERSION}/${phoneNumberId}/messages`,
      {
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: message.target,
          type: 'template',
          template: {
            name: templateName,
            language: { policy: 'deterministic', code: templateLanguage },
            components: [
              { type: 'body', parameters: code },
              { type: 'button', sub_type: 'url', index: '0', parameters: code },
            ],
          },
        }),
      },
    );
    if (!(response instanceof Response)) return response;
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: { code?: unknown };
      } | null;
      const failure = httpFailure(response.status);
      const number = body?.error?.code;
      return typeof number === 'number'
        ? { ...failure, errorClass: `${failure.errorClass}_${number}` }
        : failure;
    }
    const sent = (await response.json().catch(() => null)) as {
      messages?: Array<{ id?: unknown }>;
    } | null;
    return { outcome: 'ACCEPTED', providerMessageId: messageId(sent?.messages?.[0]?.id) };
  }
}
