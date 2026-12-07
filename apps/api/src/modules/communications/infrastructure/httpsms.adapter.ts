import { Inject, Injectable, Optional } from '@nestjs/common';
import type { OutboundMessage, ProviderAdapter, ProviderResult } from '../domain/delivery.js';
import { codeText, httpFailure, postToProvider } from './sms-http.js';

/** Overridden only by tests (a local stub). Never configurable from the environment or the API. */
export const HTTPSMS_BASE_URL = Symbol('HTTPSMS_BASE_URL');

/**
 * httpSMS (D-019), https://docs.httpsms.com: an Android phone sends the SMS. HTTP 200 only means
 * the message is queued for that phone, which may be offline or throttled; the chain stops there.
 * The answer echoes the text with the code, so it is never read, logged or stored.
 */
@Injectable()
export class HttpSmsAdapter implements ProviderAdapter {
  readonly key = 'httpsms';
  readonly developmentOnly = false;
  readonly channels = ['SMS'] as const;
  readonly credentialFields = ['apiKey', 'from'] as const;

  constructor(
    @Optional() @Inject(HTTPSMS_BASE_URL) private readonly baseUrl = 'https://api.httpsms.com',
  ) {}

  async send(
    message: OutboundMessage,
    credentials?: Record<string, string>,
  ): Promise<ProviderResult> {
    if (!('code' in message)) return { outcome: 'REJECTED', errorClass: 'CHANNEL_NOT_SUPPORTED' };
    const { apiKey, from } = credentials ?? {};
    if (!apiKey || !from) return { outcome: 'REJECTED', errorClass: 'NO_CREDENTIALS' };
    const response = await postToProvider(`${this.baseUrl}/v1/messages/send`, {
      headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        from,
        to: message.target,
        content: codeText(message.code),
        request_id: message.referenceId,
      }),
    });
    if (!(response instanceof Response)) return response;
    await response.body?.cancel();
    return response.ok ? { outcome: 'ACCEPTED' } : httpFailure(response.status);
  }
}
