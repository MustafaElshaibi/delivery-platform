import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/** BFF configuration (server-only). Read lazily inside handlers, never at module scope. */
const schema = z.object({
  NODE_ENV: z.string().default('development'),
  API_BASE_URL: z.url({ protocol: /^https?$/ }),
  /**
   * API origin as the browser reaches it, for the realtime connection (T-RT-001). Defaults to
   * API_BASE_URL, which is right when the browser and the BFF reach the API at the same address.
   */
  API_PUBLIC_URL: z.url({ protocol: /^https?$/ }).optional(),
  SESSION_SECRET: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be base64 of 32 bytes'),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

export type BffConfig = z.infer<typeof schema>;

let cached: BffConfig | undefined;

export function bffConfig(): BffConfig {
  if (cached) return cached;
  const envFile = resolve(process.cwd(), '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile); // real env vars win
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid merchant-web configuration:\n  - ${issues.join('\n  - ')}`);
  }
  const config = parsed.data;
  const deployed = config.NODE_ENV === 'production' || config.NODE_ENV === 'staging';
  if (deployed && !config.COOKIE_SECURE) {
    throw new Error('COOKIE_SECURE must be true outside local development');
  }
  if (deployed && config.SESSION_SECRET.startsWith('ZGV2LW9ubHkt')) {
    throw new Error('The example SESSION_SECRET must not be used outside local development');
  }
  cached = config;
  return config;
}
