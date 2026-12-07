import type { Attributes, AttributeValue } from '@opentelemetry/api';
import { REDACT_PATHS } from '../logging/redact-paths.js';

/**
 * Last line of defence for anything leaving the process as telemetry or an error report
 * (plan §20.3): tokens, codes, addresses and phone numbers never go out. Reuses the Pino
 * redaction list, so one place decides what is sensitive.
 */
export const CENSOR = '[REDACTED]';

/** `req.headers["x-api-key"]` → `x-api-key`, `*.otp` → `otp`. */
const SENSITIVE_LEAVES = new Set(
  REDACT_PATHS.map((path) => /(?:\["([^"]+)"\]|\.?([^.[\]"]+))$/.exec(path))
    .map((match) => (match?.[1] ?? match?.[2] ?? '').toLowerCase())
    .filter((leaf) => leaf.length > 0),
);
const SENSITIVE_NAME = /passw|secret|token|otp|authorization|cookie|phone|email|api[-_]?key/i;
/** Semantic-convention keys holding the caller's address (personal data). */
const CLIENT_ADDRESS_KEYS = new Set(['client.address', 'network.peer.address', 'net.peer.ip']);
const URL_KEYS = new Set(['url.full', 'url.path', 'http.url', 'http.target']);
const SQL_KEYS = new Set(['db.query.text', 'db.statement']);

export function isSensitiveKey(key: string): boolean {
  const leaf = key.slice(key.lastIndexOf('.') + 1).toLowerCase();
  return SENSITIVE_LEAVES.has(leaf) || SENSITIVE_NAME.test(key) || CLIENT_ADDRESS_KEYS.has(key);
}

/** Removes secrets and contact data from free text (messages, stacks). */
export function scrubText(text: string): string {
  return (
    text
      // JSON Web Tokens and bearer/basic credentials.
      .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, CENSOR)
      .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/g, `$1 ${CENSOR}`)
      // Credentials inside connection strings.
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, `$1${CENSOR}@`)
      // Query strings (tickets, provider keys).
      .replace(/\?[\w%.~-]+=[^\s"']*/g, '')
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, CENSOR)
      // Phone numbers (E.164 or national) and long digit codes; UUID parts are left alone.
      .replace(/\+\d[\d ()-]{6,18}\d|(?<![\w-])\d{8,19}(?![\w-])/g, CENSOR)
      // PostgreSQL echoes row values: `Key (phone)=(…)`.
      .replace(/=\([^)]*\)/g, `=(${CENSOR})`)
  );
}

function scrubUrl(value: string): string {
  const withoutQuery = value.split(/[?#]/, 1)[0] ?? '';
  // Long opaque path segments are links or tokens, not identifiers (UUIDs are 36 characters).
  return scrubText(withoutQuery.replace(/(?<=\/)[\w.~-]{37,}(?=\/|$)/g, CENSOR));
}

/** Statements are parameterised; this covers literals written into raw SQL. */
function scrubSql(value: string): string {
  return value.replace(/'(?:[^']|'')*'/g, `'?'`);
}

function scrubValue(key: string, value: AttributeValue): AttributeValue {
  if (isSensitiveKey(key)) return CENSOR;
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === 'string' ? scrubText(item) : item)) as string[];
  }
  if (typeof value !== 'string') return value;
  if (URL_KEYS.has(key)) return scrubUrl(value);
  if (SQL_KEYS.has(key)) return scrubSql(value);
  return scrubText(value);
}

export function scrubAttributes(attributes: Attributes): Attributes {
  const clean: Attributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || key === 'url.query') continue;
    clean[key] = scrubValue(key, value);
  }
  return clean;
}

/** Deep copy of a context object with sensitive fields censored (error reports). */
export function scrubContext(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 4) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.map((item) => scrubContext(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      isSensitiveKey(key) ? CENSOR : scrubContext(item, depth + 1),
    ]),
  );
}
