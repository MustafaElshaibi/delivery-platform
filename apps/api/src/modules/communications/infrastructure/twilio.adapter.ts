import { Inject, Injectable, Optional } from '@nestjs/common';
import type { OutboundMessage, ProviderAdapter, ProviderResult } from '../domain/delivery.js';

/** Overridden only by tests (a local stub). Never configurable from the environment or the API. */
export const TWILIO_BASE_URL = Symbol('TWILIO_BASE_URL');

/** One segment in UCS-2, Arabic and English. */
const text = (code: string) => `رمز وصّل: ${code}\nWassel code: ${code}`;

/** Connection errors that prove nothing was sent. Anything else may have reached Twilio. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

/**
 * Twilio Programmable Messaging (D-019). Response bodies are never logged or stored: they can
 * echo the message. Only Twilio's numeric error code is kept.
 */
@Injectable()
export class TwilioAdapter implements ProviderAdapter {
  readonly key = 'twilio';
  readonly developmentOnly = false;
  readonly channels = ['SMS'] as const;
  readonly credentialFields = ['accountSid', 'authToken', 'from'] as const;

  constructor(
    @Optional() @Inject(TWILIO_BASE_URL) private readonly baseUrl = 'https://api.twilio.com',
  ) {}

  async send(
    message: OutboundMessage,
    credentials?: Record<string, string>,
  ): Promise<ProviderResult> {
    if (!('code' in message)) return { outcome: 'REJECTED', errorClass: 'CHANNEL_NOT_SUPPORTED' };
    const { accountSid, authToken, from } = credentials ?? {};
    if (!accountSid || !authToken || !from) {
      return { outcome: 'REJECTED', errorClass: 'NO_CREDENTIALS' };
    }
    let response: Response;
    try {
      response = await fetch(
        `${this.baseUrl}/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
        {
          method: 'POST',
          headers: {
            authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
          },
          // A sender starting with MG is a Messaging Service, anything else a number or sender ID.
          body: new URLSearchParams({
            To: message.target,
            [from.startsWith('MG') ? 'MessagingServiceSid' : 'From']: from,
            Body: text(message.code),
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        },
      );
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      return code && NOT_SENT.has(code)
        ? { outcome: 'RETRYABLE', errorClass: code }
        : { outcome: 'UNKNOWN', errorClass: 'NO_ANSWER' };
    }
    if (response.ok) return { outcome: 'ACCEPTED' };
    const body = (await response.json().catch(() => ({}))) as { code?: unknown };
    const errorClass = `HTTP_${response.status}${typeof body.code === 'number' ? `_${body.code}` : ''}`;
    if (response.status === 429) return { outcome: 'RETRYABLE', errorClass };
    return { outcome: response.status < 500 ? 'REJECTED' : 'UNKNOWN', errorClass };
  }
}
