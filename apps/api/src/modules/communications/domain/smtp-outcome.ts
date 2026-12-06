import type { ProviderResult } from './delivery.js';

export interface SmtpFailure {
  code?: string | undefined;
  responseCode?: number | undefined;
  message?: string | undefined;
}

/** Failures that happen before the message can have left (D-019: a timeout is not a failure). */
const BEFORE_SENDING = /connect E|connection timeout|greeting never received|getaddrinfo/i;

/** Maps an SMTP client error. Only a short class is kept: server replies can echo addresses. */
export function classifySmtpError(error: SmtpFailure): ProviderResult {
  const { code, responseCode, message = '' } = error;
  if (responseCode) {
    const errorClass = `SMTP_${responseCode.toString()}`;
    return { outcome: responseCode >= 500 ? 'REJECTED' : 'RETRYABLE', errorClass };
  }
  const errorClass = code ?? 'ERROR';
  if (code === 'EAUTH' || code === 'EENVELOPE') return { outcome: 'REJECTED', errorClass };
  if (code === 'EDNS' || code === 'ETLS' || BEFORE_SENDING.test(message)) {
    return { outcome: 'RETRYABLE', errorClass };
  }
  return { outcome: 'UNKNOWN', errorClass };
}
