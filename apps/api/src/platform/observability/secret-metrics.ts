import { type Counter, metrics } from '@opentelemetry/api';
import { SecretBoxError, type SecretPurpose } from '../../common/security/secret-box.js';

let unreadable: Counter | undefined;

/** Says which stored value it was. Never anything read from the value. */
export type SecretLocation = { provider: string } | { rowId: string; provider?: string };

/**
 * A stored value that had to be read could not be: the caller goes on to refuse, and this makes it
 * visible. `security.secret_unreadable` (purpose, code). The error itself is never logged, because
 * a parse error quotes the decrypted text.
 */
export function reportUnreadableSecret(
  logger: { warn: (fields: object, message: string) => void },
  purpose: SecretPurpose,
  location: SecretLocation,
  error?: unknown,
): void {
  const code =
    error === undefined
      ? 'SECRET_KEY_MISSING'
      : error instanceof SecretBoxError
        ? error.code
        : 'SECRET_CONTENT_INVALID';
  unreadable ??= metrics.getMeter('delivery-platform').createCounter('security.secret_unreadable');
  unreadable.add(1, { purpose, code });
  logger.warn({ purpose, code, ...location }, 'A stored secret could not be read');
}
