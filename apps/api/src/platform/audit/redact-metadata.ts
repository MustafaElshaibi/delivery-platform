import { CENSOR, isSensitiveKey } from '../observability/redaction.js';

/**
 * Defensive redaction of audit metadata before it is shown. Writers must not store secrets or
 * contact data at all (audit-log.service.ts); should one slip through, a value under a sensitive
 * key (the logging redaction list) is still not returned. Other values are shown as stored:
 * amounts and ids are what an auditor came for.
 */
export function redactMetadata(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 8) return CENSOR;
  if (Array.isArray(value)) return value.map((item) => redactMetadata(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      isSensitiveKey(key) ? CENSOR : redactMetadata(item, depth + 1),
    ]),
  );
}
