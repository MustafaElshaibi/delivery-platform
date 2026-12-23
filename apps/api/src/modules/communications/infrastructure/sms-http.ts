import type { ProviderResult, OutboundCode, OutboundText } from '../domain/delivery.js';

/** One segment in UCS-2, Arabic and English. */
export const codeText = (code: string) => `رمز وصّل: ${code}\nWassel code: ${code}`;

/** The message text: the published template's, or the built-in one. */
export const smsText = (message: OutboundCode | OutboundText) =>
  'code' in message ? (message.text ?? codeText(message.code)) : message.text;

/** Connection errors that prove nothing was sent. Anything else may have reached the provider. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

/**
 * One POST to a provider. Without an answer the result says whether the message certainly did not
 * leave (RETRYABLE) or may have (UNKNOWN). Redirects are refused, so credentials go nowhere else.
 */
export async function postToProvider(
  url: string,
  init: { headers: Record<string, string>; body: string | URLSearchParams },
): Promise<Response | ProviderResult> {
  try {
    return await fetch(url, {
      ...init,
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    return code && NOT_SENT.has(code)
      ? { outcome: 'RETRYABLE', errorClass: code }
      : { outcome: 'UNKNOWN', errorClass: 'NO_ANSWER' };
  }
}

/** The result of a non-2xx answer: throttled is retryable, 5xx gives no verdict. */
export function httpFailure(status: number): ProviderResult {
  const errorClass = `HTTP_${status}`;
  if (status === 429) return { outcome: 'RETRYABLE', errorClass };
  return { outcome: status < 500 ? 'REJECTED' : 'UNKNOWN', errorClass };
}
