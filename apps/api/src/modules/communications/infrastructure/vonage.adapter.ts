import { Inject, Injectable, Optional } from '@nestjs/common';
import type { OutboundMessage, ProviderAdapter, ProviderResult } from '../domain/delivery.js';
import { codeText, httpFailure, postToProvider } from './sms-http.js';

/** Overridden only by tests (a local stub). Never configurable from the environment or the API. */
export const VONAGE_BASE_URL = Symbol('VONAGE_BASE_URL');

/** Throttled, out of credit, too many connections: not sent, could work later. */
const RETRYABLE_STATUS = new Set(['1', '9', '10']);
/** Vonage "internal error": no verdict on the message. */
const UNKNOWN_STATUS = new Set(['5']);

/**
 * Vonage SMS API (D-019), https://developer.vonage.com/en/api/sms. It answers HTTP 200 with one
 * status per message part; "0" means accepted, not delivered. Bodies are never logged or stored.
 */
@Injectable()
export class VonageAdapter implements ProviderAdapter {
  readonly key = 'vonage';
  readonly developmentOnly = false;
  readonly channels = ['SMS'] as const;
  readonly credentialFields = ['apiKey', 'apiSecret', 'from'] as const;

  constructor(
    @Optional() @Inject(VONAGE_BASE_URL) private readonly baseUrl = 'https://rest.nexmo.com',
  ) {}

  async send(
    message: OutboundMessage,
    credentials?: Record<string, string>,
  ): Promise<ProviderResult> {
    if (!('code' in message)) return { outcome: 'REJECTED', errorClass: 'CHANNEL_NOT_SUPPORTED' };
    const { apiKey, apiSecret, from } = credentials ?? {};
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
        text: codeText(message.code),
        type: 'unicode',
      }),
    });
    if (!(response instanceof Response)) return response;
    if (!response.ok) return httpFailure(response.status);
    const body = (await response.json().catch(() => null)) as {
      messages?: Array<{ status?: unknown }>;
    } | null;
    const statuses = (body?.messages ?? []).map((m) => String(m.status));
    if (statuses.length === 0) return { outcome: 'UNKNOWN', errorClass: 'BAD_ANSWER' };
    const failed = statuses.find((s) => s !== '0');
    if (failed === undefined) return { outcome: 'ACCEPTED' };
    const errorClass = `VONAGE_${failed.replace(/\D/g, '').slice(0, 6)}`;
    // Part of the message went out: another provider must not send a second one.
    if (statuses.includes('0') || UNKNOWN_STATUS.has(failed)) {
      return { outcome: 'UNKNOWN', errorClass };
    }
    return { outcome: RETRYABLE_STATUS.has(failed) ? 'RETRYABLE' : 'REJECTED', errorClass };
  }
}
