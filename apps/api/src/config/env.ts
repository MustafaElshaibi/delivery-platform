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

/** Empty strings (e.g. `JWT_KEY_ID=` in .env) count as unset. */
const optionalText = (max = 10_000) =>
  z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).max(max).optional());

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']),
    APP_PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    CORS_ORIGINS: commaSeparatedOrigins,
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    DATABASE_URL: z
      .string()
      .regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// connection string'),
    REDIS_URL: z.string().regex(/^rediss?:\/\//, 'must be a redis:// or rediss:// URL'),
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(50).max(60_000).default(1000),
    OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
    SWAGGER_ENABLED: booleanFlag,
    /** Worker liveness file, touched by every outbox relay iteration (see src/healthcheck.ts). */
    WORKER_HEARTBEAT_FILE: optionalText(),

    // ── Rate limiting (T-FOUND-019) ──
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(300),
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(10),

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
    /** Merchant invitation validity (D-022). */
    MERCHANT_INVITATION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(72),
    /** D-006: a price quote is valid this long (default 5 min). */
    QUOTE_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(5),
    /** D-006: remind the branch this long after an order is placed (default 3 min). */
    ORDER_ACCEPT_REMINDER_MINUTES: z.coerce.number().int().min(1).max(60).default(3),
    /** D-006: an order not accepted this long after it is placed expires (default 8 min). */
    ORDER_ACCEPT_TIMEOUT_MINUTES: z.coerce.number().int().min(2).max(120).default(8),
    /** D-006: database recovery sweep for deadlines (default 30 s). */
    ORDER_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(600).default(30),
    /**
     * D-021: completed orders that make a customer "established" (2 active cash orders instead of
     * 1). Not approved yet (open decision): unset means nobody is established, so every customer
     * keeps the 1-order limit.
     */
    CASH_ESTABLISHED_MIN_COMPLETED_ORDERS: z.coerce.number().int().min(1).max(1000).optional(),
    /** D-021 active cash orders per customer: new / established (approved defaults 1 / 2). */
    /**
     * D-008 approved defaults (configurable). The search widens to the next radius only when no
     * eligible courier is found at the current one.
     */
    DISPATCH_OFFER_TTL_SECONDS: z.coerce.number().int().min(10).max(600).default(45),
    DISPATCH_RADII_METERS: z
      .string()
      .default('3000,5000')
      .transform((v) => v.split(',').map((x) => Number(x.trim())))
      .refine(
        (r) =>
          r.length >= 1 &&
          r.every((m, i) => Number.isInteger(m) && m > 0 && (i === 0 || m > r[i - 1]!)),
        'increasing positive integers (metres)',
      ),
    /**
     * D-008 "configured maximum" radius: not approved yet. Unset = the search stops at the last
     * value of DISPATCH_RADII_METERS.
     */
    DISPATCH_MAX_RADIUS_METERS: z.coerce.number().int().min(1).max(200_000).optional(),
    DISPATCH_LOCATION_MAX_AGE_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
    DISPATCH_ESCALATE_AFTER_OFFERS: z.coerce.number().int().min(1).max(100).default(5),
    DISPATCH_ESCALATE_AFTER_MINUTES: z.coerce.number().int().min(1).max(120).default(5),
    DISPATCH_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(600).default(30),
    /**
     * D-008 courier arrival estimate for dispatch_at: not approved yet. Unset = searching starts
     * when the store accepts.
     */
    COURIER_ARRIVAL_ESTIMATE_MINUTES: z.coerce.number().int().min(0).max(120).optional(),
    /**
     * D-012 courier cash exposure limit (minor units): no value approved. Unset = exposure is
     * computed under the courier lock but nothing is blocked.
     */
    COURIER_CASH_EXPOSURE_LIMIT_MINOR: z
      .string()
      .regex(/^[0-9]{1,16}$/)
      .transform((v) => BigInt(v))
      .optional(),
    /** D-009 approved defaults: an unreachable customer needs 2 contact attempts and a 10-minute wait. */
    DELIVERY_UNREACHABLE_MIN_CONTACT_ATTEMPTS: z.coerce.number().int().min(0).max(20).default(2),
    DELIVERY_UNREACHABLE_WAIT_MINUTES: z.coerce.number().int().min(0).max(120).default(10),
    CASH_ACTIVE_ORDERS_NEW: z.coerce.number().int().min(0).max(20).default(1),
    CASH_ACTIVE_ORDERS_ESTABLISHED: z.coerce.number().int().min(0).max(20).default(2),
    /** HMAC key for OTP codes (shared by API and worker). >= 32 chars. */
    OTP_HMAC_SECRET: z.string().min(32),
    /** `dev` stores codes in Redis for local testing and is refused in production. */
    OTP_PROVIDER: z.enum(['dev', 'disabled']).default('disabled'),
    /** Base64 of 32 random bytes; encrypts TOTP secrets at rest (AES-256-GCM). */
    MFA_ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be base64 of 32 bytes'),
    ADMIN_MFA_REQUIRED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    DEFAULT_PHONE_REGION: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .default('YE'),
  })
  .superRefine((env, ctx) => {
    const deployed = env.NODE_ENV === 'production' || env.NODE_ENV === 'staging';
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
    if (deployed && /change-me|dev-only/i.test(env.OTP_HMAC_SECRET + env.MFA_ENCRYPTION_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_HMAC_SECRET'],
        message: 'placeholder secrets must not be used outside local development',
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
