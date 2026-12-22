import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';

/**
 * What the BFF keeps in the browser's session cookie. Sealed with AES-256-GCM, so the browser
 * can neither read nor modify it, and it is HttpOnly so page scripts never see the tokens.
 */
export const sessionDataSchema = z.object({
  v: z.literal(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  /** Epoch ms when the access token expires. */
  accessExpiresAt: z.number().int(),
  sessionId: z.string().min(1),
  /** MFA state of the API session (from login/refresh/verify responses). */
  mfa: z.enum(['SATISFIED', 'PENDING_VERIFICATION', 'ENROLLMENT_REQUIRED']),
});
export type SessionData = z.infer<typeof sessionDataSchema>;

const VERSION = 'v1';

export function sealSession(data: SessionData, keyBase64: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), body]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
}

/** Returns null for anything that is not an intact cookie sealed with this key. */
export function unsealSession(sealed: string, keyBase64: string): SessionData | null {
  try {
    const [version, iv, tag, body] = sealed.split('.');
    if (version !== VERSION || !iv || !tag || !body) return null;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(keyBase64, 'base64'),
      Buffer.from(iv, 'base64url'),
      // Without the length, Node also accepts a tag cut down to 4 bytes.
      { authTagLength: 16 },
    );
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const json = Buffer.concat([
      decipher.update(Buffer.from(body, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = sessionDataSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Refresh slightly before expiry so a request never reaches the API with a dying token. */
export const REFRESH_SKEW_MS = 30_000;

export function needsRefresh(session: SessionData, now = Date.now()): boolean {
  return session.accessExpiresAt - REFRESH_SKEW_MS <= now;
}

/**
 * Runs `refresh` at most once per refresh token at a time and briefly remembers the outcome.
 * Parallel requests from one browser carry the same (old) cookie; without this, the second
 * request would present an already-rotated refresh token and the API would revoke the whole
 * session (reuse detection, ADR-0006). Scope: one BFF process — multiple instances need sticky
 * sessions or a shared store (documented in docs/client-apps.md).
 */
export class RefreshCoordinator<T> {
  private readonly inFlight = new Map<string, { promise: Promise<T>; settledAt?: number }>();

  constructor(private readonly rememberMs = 30_000) {}

  run(refreshToken: string, refresh: () => Promise<T>): Promise<T> {
    this.evict();
    const existing = this.inFlight.get(refreshToken);
    if (existing) return existing.promise;
    const entry: { promise: Promise<T>; settledAt?: number } = {
      promise: refresh().finally(() => {
        entry.settledAt = Date.now();
      }),
    };
    this.inFlight.set(refreshToken, entry);
    return entry.promise;
  }

  private evict() {
    const now = Date.now();
    for (const [key, entry] of this.inFlight) {
      if (entry.settledAt !== undefined && now - entry.settledAt > this.rememberMs) {
        this.inFlight.delete(key);
      }
    }
  }
}
