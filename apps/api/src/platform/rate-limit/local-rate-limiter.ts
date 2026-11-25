/**
 * In-process fixed-window limiter with blocking, used ONLY as the fallback for sensitive (auth)
 * buckets while Redis is unavailable (T-SEC-005). Memory is bounded: when `maxKeys` is reached,
 * expired entries are pruned first, then the oldest keys are evicted (Map insertion order).
 *
 * Limits are per process, so with N API instances an attacker gets at most N × limit during a
 * Redis outage — bounded, unlike failing open. Account-level protections (login lockout, OTP and
 * MFA attempt limits) are enforced in PostgreSQL regardless.
 */
interface Entry {
  hits: number;
  windowEndsAt: number;
  blockedUntil: number;
}

export interface LocalLimit {
  limit: number;
  windowMs: number;
  blockMs: number;
}

export class LocalRateLimiter {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly maxKeys = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns 0 when allowed, otherwise the remaining block time in ms. */
  hit(key: string, { limit, windowMs, blockMs }: LocalLimit): number {
    const now = this.now();
    let entry = this.entries.get(key);
    if (entry && entry.blockedUntil > now) return entry.blockedUntil - now;
    if (!entry || entry.windowEndsAt <= now) {
      this.makeRoom();
      entry = { hits: 0, windowEndsAt: now + windowMs, blockedUntil: 0 };
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    entry.hits += 1;
    if (entry.hits > limit) {
      entry.blockedUntil = now + blockMs;
      return blockMs;
    }
    return 0;
  }

  get size(): number {
    return this.entries.size;
  }

  private makeRoom(): void {
    if (this.entries.size < this.maxKeys) return;
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.windowEndsAt <= now && entry.blockedUntil <= now) this.entries.delete(key);
    }
    while (this.entries.size >= this.maxKeys) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
