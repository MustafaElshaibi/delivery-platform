import { z } from 'zod';

/**
 * Environment contract for both the API and the worker process.
 * Validated once at startup; the process refuses to start on invalid configuration
 * (plan §24 Phase 1: "environment variable validation").
 */
const booleanFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

const commaSeparatedOrigins = z
  .string()
  .default('')
  .transform((raw) =>
    raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  )
  .pipe(z.array(z.url({ protocol: /^https?$/ })));

const is32ByteKey = (v: string): boolean => Buffer.from(v, 'base64').length === 32;

/** Comma-separated secrets a rotation still reads with; empty or unset = none. */
const previousSecrets = (valid: (v: string) => boolean, message: string) =>
  z
    .string()
    .default('')
    .transform((raw) =>
      raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    )
    .pipe(z.array(z.string().refine(valid, message)).max(10));

/** Empty strings (e.g. `JWT_KEY_ID=` in .env) count as unset. */
const optionalText = (max = 10_000) =>
  z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).max(max).optional());

const ownMapService = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z
    .url({ protocol: /^https?$/ })
    .refine(
      (v) => !/(^|\.)(project-osrm\.org|komoot\.io)$/.test(new URL(v).hostname),
      'the public demo servers may not be used',
    )
    .optional(),
);

export const envSchema = z
  .object({
    /**
     * Retention (T-OPS-006, D-023). Production deletes nothing until the policy has had its legal
     * review and this is set to true; dry runs and counts always work. Other environments purge.
     */
    RETENTION_PRODUCTION_PURGE_APPROVED: booleanFlag.default(false),
    /** Cron (UTC) of the nightly retention run in the worker. */
    RETENTION_SCHEDULE_CRON: z.string().min(9).max(100).default('0 1 * * *'),
    RETENTION_BATCH_SIZE: z.coerce.number().int().min(1).max(10_000).default(1000),
    // ── Observability (T-OPS-001, ADR-0030). Off by default: nothing is loaded or sent. ──
    OTEL_ENABLED: booleanFlag,
    /** OTLP/HTTP base URL (`/v1/traces` and `/v1/metrics` are appended). */
    OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url({ protocol: /^https?$/ }).optional(),
    ),
    /** `key=value,key2=value2`; may hold an API key, so it is a secret. */
    OTEL_EXPORTER_OTLP_HEADERS: z.string().max(4000).default(''),
    OTEL_TRACES_SAMPLE_RATIO: z.coerce.number().min(0).max(1).default(1),
    OTEL_METRIC_EXPORT_INTERVAL_MS: z.coerce.number().int().min(1000).max(600_000).default(60_000),
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']),
    APP_PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    CORS_ORIGINS: commaSeparatedOrigins,
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    /**
     * Proxies to trust by address instead of a hop count (session 28, T-OPS-010): comma-separated
     * IPs or CIDR ranges, or Express names (`loopback`, `uniquelocal`). Needed when requests reach
     * the API through a different number of proxies (mobile: reverse proxy; web: reverse proxy +
     * console BFF). When set, it replaces TRUST_PROXY_HOPS.
     */
    TRUST_PROXY_SUBNETS: z
      .string()
      .default('')
      .transform((raw) =>
        raw
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0),
      )
      .pipe(
        z.array(
          z
            .string()
            .regex(
              /^(loopback|linklocal|uniquelocal|[0-9.]+(\/[0-9]{1,2})?|[0-9a-fA-F:]+(\/[0-9]{1,3})?)$/,
              'an IP, a CIDR range, loopback, linklocal or uniquelocal',
            ),
        ),
      ),
    DATABASE_URL: z
      .string()
      .regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// connection string'),
    REDIS_URL: z.string().regex(/^rediss?:\/\//, 'must be a redis:// or rediss:// URL'),
    /**
     * Prefix of the Socket.IO Redis channels. Redis channels ignore the database number, so two
     * installations (or test runs) sharing one server need their own; API and worker must agree.
     */
    REALTIME_CHANNEL_PREFIX: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]{1,64}$/, 'letters, digits, "_", ".", ":" or "-"')
      .default('socket.io'),
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(50).max(60_000).default(1000),
    OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
    OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(10),
    SWAGGER_ENABLED: booleanFlag,
    /** Worker liveness file, touched by every outbox relay iteration (see src/healthcheck.ts). */
    WORKER_HEARTBEAT_FILE: optionalText(),

    // ── Rate limiting (T-FOUND-019) ──
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(300),
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(10),
    /** Courier GPS: six reports per 15 s, allowing normal 5 s updates and a short burst. */
    COURIER_LOCATION_RATE_LIMIT_PER_15_SECONDS: z.coerce.number().int().min(1).default(6),
    /** Changing requests (not GET/HEAD/OPTIONS) one signed-in account may make, on any address. */
    ACCOUNT_WRITES_PER_MINUTE: z.coerce.number().int().min(1).default(120),
    /** New rows one account may create in an hour (ASVS 2.4.1). */
    ACCOUNT_ORDERS_PER_HOUR: z.coerce.number().int().min(1).default(20),
    ACCOUNT_SUPPORT_TICKETS_PER_HOUR: z.coerce.number().int().min(1).default(10),
    ACCOUNT_SUPPORT_MESSAGES_PER_HOUR: z.coerce.number().int().min(1).default(60),
    ACCOUNT_DELIVERY_MESSAGES_PER_HOUR: z.coerce.number().int().min(1).default(120),
    ACCOUNT_UPLOADS_PER_HOUR: z.coerce.number().int().min(1).default(500),

    // ── Identity (D-002, ADR-0006) ──
    /** Base64 of a PKCS#8 PEM Ed25519 private key. Required in staging/production. */
    JWT_PRIVATE_KEY: optionalText(),
    JWT_KEY_ID: optionalText(64),
    /** JSON array of {kid, publicKey (base64 SPKI PEM)} still accepted during key rotation. */
    JWT_PREVIOUS_PUBLIC_KEYS: z.string().default('[]'),
    JWT_ISSUER: z.string().min(1).default('delivery-platform'),
    JWT_AUDIENCE: z.string().min(1).default('delivery-platform-api'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
    /** Session lifetimes in minutes (D-002c approved defaults; configurable). MOBILE = customer app. */
    SESSION_MOBILE_ABSOLUTE_MINUTES: z.coerce
      .number()
      .int()
      .min(5)
      .default(90 * 24 * 60),
    SESSION_MOBILE_IDLE_MINUTES: z.coerce
      .number()
      .int()
      .min(5)
      .default(30 * 24 * 60),
    SESSION_COURIER_MOBILE_ABSOLUTE_MINUTES: z.coerce
      .number()
      .int()
      .min(5)
      .default(30 * 24 * 60),
    SESSION_COURIER_MOBILE_IDLE_MINUTES: z.coerce
      .number()
      .int()
      .min(5)
      .default(7 * 24 * 60),
    SESSION_MERCHANT_WEB_ABSOLUTE_MINUTES: z.coerce
      .number()
      .int()
      .min(5)
      .default(7 * 24 * 60),
    SESSION_MERCHANT_WEB_IDLE_MINUTES: z.coerce
      .number()
      .int()
      .min(5)
      .default(12 * 60),
    SESSION_ADMIN_WEB_ABSOLUTE_MINUTES: z.coerce
      .number()
      .int()
      .min(5)
      .default(12 * 60),
    SESSION_ADMIN_WEB_IDLE_MINUTES: z.coerce.number().int().min(5).default(30),
    /**
     * Business policies (dispatch, cash limits, order limits, deadlines, quote and invitation
     * validity) are not environment settings: they live in policy_revisions and are managed from
     * the Admin Dashboard (DC-001, ADR-0012). Only infrastructure timings stay here.
     */
    /** D-006: database recovery sweep for deadlines (default 30 s). */
    ORDER_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(600).default(30),
    /** D-008: database recovery sweep for dispatch (default 30 s). */
    DISPATCH_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(600).default(30),
    /** T-SETTLEMENT-003: how often the daily cash reconciliation checks for a day to close (60). */
    CASH_RECONCILIATION_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(720).default(60),
    /** HMAC key for OTP codes (shared by API and worker). >= 32 chars. */
    OTP_HMAC_SECRET: z.string().min(32),
    /**
     * `dev`: when no provider route is configured, keep codes in Redis for local testing (refused
     * in production). Configured routes win (ADR-0026).
     */
    OTP_PROVIDER: z.enum(['dev', 'disabled']).default('disabled'),
    /** Enables the deterministic maps adapter in tests/local development only. */
    MAPS_TEST_ADAPTER_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /**
     * Our own OSRM and Photon servers on the private network (ADR-0053). Empty: that provider is
     * unavailable even when the Maps page selects it. Never a public demo server.
     */
    MAPS_OSRM_URL: ownMapService,
    MAPS_PHOTON_URL: ownMapService,
    /**
     * Allow-listed base URL the hosted payment page returns the customer to (ADR-0036 §9.1). The
     * return pages never report success; the status always follows the provider.
     */
    PAYMENT_RETURN_BASE_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
    /**
     * The public https base URL of this API, given to SMS and WhatsApp providers for delivery
     * receipts (ADR-0026). Empty: no receipts are asked for and every one is refused.
     */
    COMMUNICATION_RECEIPT_BASE_URL: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url().optional(),
    ),
    /** T-PAYMENT-002: sandbox is explicitly opted into and never available in production. */
    PAYMENT_PROVIDER: z.enum(['disabled', 'fake-sandbox', 'stripe']).default('disabled'),
    /**
     * T-SETTLEMENT-004 R7 (D-041): the payout provider. No real adapter exists; `fake-sandbox` is an
     * in-process development double, refused at startup in production. `disabled` refuses the
     * PROVIDER payout method everywhere.
     */
    PAYOUT_PROVIDER: z.enum(['disabled', 'fake-sandbox']).default('disabled'),
    /** The signing secret of the fake payout provider's webhooks (development and tests only). */
    PAYOUT_WEBHOOK_SECRET: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.string().min(16).max(256).optional(),
    ),
    /**
     * T-PAYMENT-007: Stripe is TEST MODE ONLY. In production the adapter is not registered unless
     * this is on (it stays off until eligibility, currencies, legal and settlement are verified).
     */
    PAYMENTS_PRODUCTION_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /** T-PAYMENT-003: largest accepted webhook body (default 256 KiB); larger bodies are refused. */
    PAYMENT_WEBHOOK_MAX_BYTES: z.coerce.number().int().min(1024).max(2_097_152).default(262_144),
    /** Base64 of 32 random bytes; encrypts TOTP secrets at rest (AES-256-GCM). */
    MFA_ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be base64 of 32 bytes'),
    /** Former MFA keys, still read until `keys:rotate --check` passes (key-rotation runbook). */
    MFA_ENCRYPTION_PREVIOUS_KEYS: previousSecrets(is32ByteKey, 'must be base64 of 32 bytes'),
    /** How long one proof of identity allows sensitive actions (T-AUTH-018, D-002c). */
    STEP_UP_MAX_AGE_MINUTES: z.coerce.number().int().min(1).max(720).default(15),
    /**
     * T-NOTIFY-003 (ADR-0039): the Firebase service-account JSON for push (a secret; never logged).
     * Unset: push is "not configured" and deliveries are recorded as skipped.
     */
    FIREBASE_SERVICE_ACCOUNT_JSON: optionalText(20_000),
    /** Base64 of 32 bytes; encrypts SMS and email provider credentials. Unset: none can be saved. */
    COMMUNICATION_CREDENTIALS_KEY: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .string()
        .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be base64 of 32 bytes')
        .optional(),
    ),
    COMMUNICATION_CREDENTIALS_PREVIOUS_KEYS: previousSecrets(
      is32ByteKey,
      'must be base64 of 32 bytes',
    ),
    /**
     * T-SETTLEMENT-004 R6: base64 of 32 bytes; encrypts payout destination details. Required to
     * propose a destination; unset: none can be saved.
     */
    PAYOUT_DETAILS_KEY: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .string()
        .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be base64 of 32 bytes')
        .optional(),
    ),
    PAYOUT_DETAILS_PREVIOUS_KEYS: previousSecrets(is32ByteKey, 'must be base64 of 32 bytes'),
    /**
     * Former OTP_HMAC_SECRET values, used only to open values sealed in pending outbox events and
     * jobs. Codes, PINs and recovery codes are keyed hashes and never verify with these.
     */
    OUTBOX_SEAL_PREVIOUS_SECRETS: previousSecrets(
      (v) => v.length >= 32,
      'must be >= 32 characters',
    ),
    /**
     * Production gate for money movement (settlement-lifecycle §8.3): while false, payouts stay
     * APPROVED and collections cannot be confirmed in production. No effect elsewhere.
     */
    SETTLEMENT_PAYOUTS_PRODUCTION_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /**
     * Production gate for refunds decided from item claims (T-PAYMENT-009): the rules (D-173) are
     * development rules no accountant has confirmed. While false, such a refund cannot be approved
     * in production. No effect elsewhere.
     */
    ITEM_CLAIM_REFUNDS_PRODUCTION_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /**
     * T-SETTLEMENT-008: the office and courier cash records (D-173) use posting rules no
     * accountant has confirmed. While false they are refused in production, whatever the market
     * policy says. No effect elsewhere.
     */
    OFFICE_CASH_PRODUCTION_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /**
     * Email without a configured provider route (T-NOTIFY-004): Mailpit in development, e.g.
     * smtp://127.0.0.1:1025. smtps:// for implicit TLS. Production always requires TLS.
     */
    SMTP_URL: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url({ protocol: /^smtps?$/ }).optional(),
    ),
    /**
     * The only SMTP hosts and ports that settings saved in the admin console may use (ASVS 1.3.6).
     * Comma-separated host names. Empty: nothing in production and staging, anything elsewhere.
     * SMTP_URL is the operator's own setting and is not checked against them.
     */
    SMTP_ALLOWED_HOSTS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((h) => h.trim().toLowerCase())
          .filter(Boolean),
      ),
    SMTP_ALLOWED_PORTS: z
      .string()
      .default('25,465,587,2525')
      .transform((v) => v.split(',').map((p) => Number(p.trim())))
      .pipe(z.array(z.number().int().min(1).max(65535)).min(1)),
    /** Sender address for SMTP_URL. */
    EMAIL_FROM: z.preprocess((v) => (v === '' ? undefined : v), z.email().optional()),
    /** Public addresses of the consoles, for links in emails. Unset: emails carry no link. */
    MERCHANT_WEB_URL: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url({ protocol: /^https?$/ }).optional(),
    ),
    ADMIN_WEB_URL: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url({ protocol: /^https?$/ }).optional(),
    ),
    ADMIN_MFA_REQUIRED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /** Merchant OWNERs need a second factor to use owner rights (D-061a). */
    MERCHANT_OWNER_MFA_REQUIRED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    DEFAULT_PHONE_REGION: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .default('YE'),
    /**
     * S3-compatible object storage (T-STORAGE-001; SeaweedFS by the owner's decision, any S3 store
     * works). Unset endpoint = storage off: file endpoints answer 503 and nothing else changes.
     * STORAGE_ENDPOINT is how the API reaches the store (e.g. http://storage:8333);
     * STORAGE_PUBLIC_URL is how browsers and apps reach it (presigned URLs and public files are
     * built on it; the reverse proxy must keep the Host header). Defaults to the endpoint.
     */
    STORAGE_ENDPOINT: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url({ protocol: /^https?$/ }).optional(),
    ),
    STORAGE_PUBLIC_URL: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url({ protocol: /^https?$/ }).optional(),
    ),
    STORAGE_REGION: z.string().min(1).default('us-east-1'),
    STORAGE_ACCESS_KEY: optionalText(200),
    STORAGE_SECRET_KEY: optionalText(200),
    STORAGE_PUBLIC_BUCKET: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
      .default('wassel-public'),
    STORAGE_PRIVATE_BUCKET: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
      .default('wassel-private'),
  })
  .superRefine((env, ctx) => {
    const deployed = env.NODE_ENV === 'production' || env.NODE_ENV === 'staging';
    checkEncryptionKeys(env, (path, message) =>
      ctx.addIssue({ code: 'custom', path: [path], message }),
    );
    if (env.NODE_ENV === 'production' && env.SWAGGER_ENABLED) {
      ctx.addIssue({
        code: 'custom',
        path: ['SWAGGER_ENABLED'],
        message: 'must be false in production',
      });
    }
    if (env.NODE_ENV === 'production' && env.OTP_PROVIDER === 'dev') {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_PROVIDER'],
        message: 'the development OTP provider must never be used in production',
      });
    }
    if (env.NODE_ENV === 'production' && env.MAPS_TEST_ADAPTER_ENABLED) {
      ctx.addIssue({
        code: 'custom',
        path: ['MAPS_TEST_ADAPTER_ENABLED'],
        message: 'the test maps adapter must never be used in production',
      });
    }
    if (env.NODE_ENV === 'production' && env.PAYMENT_PROVIDER === 'fake-sandbox') {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYMENT_PROVIDER'],
        message: 'the fake payment provider must never be used in production',
      });
    }
    if (env.NODE_ENV === 'production' && env.PAYOUT_PROVIDER === 'fake-sandbox') {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYOUT_PROVIDER'],
        message: 'the fake payout provider must never be used in production',
      });
    }
    if (
      env.NODE_ENV === 'staging' &&
      env.PAYOUT_PROVIDER === 'fake-sandbox' &&
      !env.PAYOUT_WEBHOOK_SECRET
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYOUT_WEBHOOK_SECRET'],
        message: 'required when the fake payout provider runs outside development',
      });
    }
    if (env.SMTP_URL && !env.EMAIL_FROM) {
      ctx.addIssue({ code: 'custom', path: ['EMAIL_FROM'], message: 'required with SMTP_URL' });
    }
    if (
      env.NODE_ENV === 'production' &&
      env.SMTP_URL &&
      ['mailpit', 'localhost', '127.0.0.1', '[::1]'].includes(new URL(env.SMTP_URL).hostname)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_URL'],
        message: 'a development mail catcher must never be used in production',
      });
    }
    for (const name of ['MERCHANT_WEB_URL', 'ADMIN_WEB_URL'] as const) {
      if (deployed && env[name] && !env[name].startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: [name], message: 'must be https outside dev/test' });
      }
    }
    if (deployed && (!env.JWT_PRIVATE_KEY || !env.JWT_KEY_ID)) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_PRIVATE_KEY'],
        message: 'JWT_PRIVATE_KEY and JWT_KEY_ID are required outside development/test',
      });
    }
    if (deployed && !env.ADMIN_MFA_REQUIRED) {
      ctx.addIssue({
        code: 'custom',
        path: ['ADMIN_MFA_REQUIRED'],
        message: 'admin MFA cannot be disabled outside development/test',
      });
    }
    if (deployed && !env.MERCHANT_OWNER_MFA_REQUIRED) {
      ctx.addIssue({
        code: 'custom',
        path: ['MERCHANT_OWNER_MFA_REQUIRED'],
        message: 'merchant owner MFA cannot be disabled outside development/test',
      });
    }
    if (deployed && /change-me|dev-only/i.test(env.OTP_HMAC_SECRET + env.MFA_ENCRYPTION_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_HMAC_SECRET'],
        message: 'placeholder secrets must not be used outside local development',
      });
    }
    if (env.OTEL_ENABLED && !env.OTEL_EXPORTER_OTLP_ENDPOINT) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTEL_EXPORTER_OTLP_ENDPOINT'],
        message: 'required when OTEL_ENABLED is true',
      });
    }
    if (env.STORAGE_ENDPOINT && (!env.STORAGE_ACCESS_KEY || !env.STORAGE_SECRET_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_ACCESS_KEY'],
        message: 'STORAGE_ACCESS_KEY and STORAGE_SECRET_KEY are required with STORAGE_ENDPOINT',
      });
    }
    if (env.STORAGE_PUBLIC_BUCKET === env.STORAGE_PRIVATE_BUCKET) {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_PUBLIC_BUCKET'],
        message: 'public and private files must live in different buckets',
      });
    }
    if (
      deployed &&
      env.STORAGE_ENDPOINT &&
      !(env.STORAGE_PUBLIC_URL ?? env.STORAGE_ENDPOINT).startsWith('https://')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_PUBLIC_URL'],
        message: 'browsers and apps must reach storage over HTTPS outside development/test',
      });
    }
    if (
      deployed &&
      env.COMMUNICATION_RECEIPT_BASE_URL &&
      !env.COMMUNICATION_RECEIPT_BASE_URL.startsWith('https://')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['COMMUNICATION_RECEIPT_BASE_URL'],
        message: 'providers must report over HTTPS outside development/test',
      });
    }
    if (deployed && /change-me/i.test(env.DATABASE_URL + env.REDIS_URL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message:
          'placeholder credentials from .env.example must not be used outside local development',
      });
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

/**
 * Keys are compared by their bytes; no message contains one. A purpose lists each key once, and no
 * two purposes encrypt with the same key. A previous key of one purpose may equal a key of another:
 * that is how a deployment that shared one key moves apart without losing data.
 */
function checkEncryptionKeys(
  env: {
    MFA_ENCRYPTION_KEY: string;
    MFA_ENCRYPTION_PREVIOUS_KEYS: string[];
    COMMUNICATION_CREDENTIALS_KEY?: string | undefined;
    COMMUNICATION_CREDENTIALS_PREVIOUS_KEYS: string[];
    PAYOUT_DETAILS_KEY?: string | undefined;
    PAYOUT_DETAILS_PREVIOUS_KEYS: string[];
  },
  refuse: (path: string, message: string) => void,
): void {
  const owners = new Map<string, string>();
  for (const [name, previousName, current, previous] of [
    [
      'MFA_ENCRYPTION_KEY',
      'MFA_ENCRYPTION_PREVIOUS_KEYS',
      env.MFA_ENCRYPTION_KEY,
      env.MFA_ENCRYPTION_PREVIOUS_KEYS,
    ],
    [
      'COMMUNICATION_CREDENTIALS_KEY',
      'COMMUNICATION_CREDENTIALS_PREVIOUS_KEYS',
      env.COMMUNICATION_CREDENTIALS_KEY,
      env.COMMUNICATION_CREDENTIALS_PREVIOUS_KEYS,
    ],
    [
      'PAYOUT_DETAILS_KEY',
      'PAYOUT_DETAILS_PREVIOUS_KEYS',
      env.PAYOUT_DETAILS_KEY,
      env.PAYOUT_DETAILS_PREVIOUS_KEYS,
    ],
  ] as const) {
    const bytes = (v: string) => Buffer.from(v, 'base64').toString('hex');
    if (!current) {
      if (previous.length) refuse(previousName, `set ${name} too: previous keys only read`);
      continue;
    }
    const all = [current, ...previous].map(bytes);
    if (new Set(all).size !== all.length) {
      refuse(previousName, `lists a key twice, or repeats ${name}`);
    }
    const other = owners.get(bytes(current));
    if (other) refuse(name, `must not be the same key as ${other}`);
    else owners.set(bytes(current), name);
  }
}

export class ConfigValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigValidationError';
  }
}

/** Parses and validates configuration. Never echoes secret values in error messages. */
export function parseEnv(source: Record<string, string | undefined>): AppEnv {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new ConfigValidationError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  return result.data;
}
