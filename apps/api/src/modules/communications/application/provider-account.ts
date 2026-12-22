import { createHash } from 'node:crypto';
import { keyRing } from '../../../common/security/key-rings.js';
import { decryptSecret } from '../../../common/security/secret-box.js';
import type { AppEnv } from '../../../config/env.js';
import { API_PREFIX } from '../../../platform/http/configure-app.js';
import { reportUnreadableSecret } from '../../../platform/observability/secret-metrics.js';

/** Route of the receipt endpoints, under the API prefix. */
export const RECEIPTS_ROUTE = 'communications/receipts';

/** The public receipt URL of one provider account, or undefined when receipts are not set up. */
export function receiptUrl(env: AppEnv, providerId: string): string | undefined {
  const base = env.COMMUNICATION_RECEIPT_BASE_URL?.replace(/\/+$/, '');
  return base ? `${base}/${API_PREFIX}/${RECEIPTS_ROUTE}/${providerId}` : undefined;
}

/** What is stored of a provider's message id: it can encode the recipient's number. */
export const messageRef = (providerMessageId: string) =>
  createHash('sha256').update(providerMessageId).digest('hex');

/** Unreadable credentials count as none. Never logs anything of them. */
export function openCredentials(
  env: AppEnv,
  logger: { warn: (fields: object, message: string) => void },
  sealed: string,
  provider: string,
): Record<string, string> | undefined {
  const ring = keyRing(env, 'communication-credentials');
  let failure: unknown;
  if (ring) {
    try {
      return JSON.parse(decryptSecret(ring, sealed)) as Record<string, string>;
    } catch (error) {
      failure = error;
    }
  }
  reportUnreadableSecret(logger, 'communication-credentials', { provider }, failure);
  return undefined;
}
