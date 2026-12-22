import { type Counter, metrics } from '@opentelemetry/api';
import { LocalRateLimiter } from '../rate-limit/local-rate-limiter.js';

export interface RefusedAccess {
  status: number;
  code: string;
  method: string;
  /** The route template, never the requested path (which can hold ids and search terms). */
  route: string;
  userId?: string;
  sessionId?: string;
  requestId?: string;
}

export interface SecurityLogLine extends RefusedAccess {
  securityEvent: 'access_refused';
  /** Events counted but not written since the previous line. */
  suppressed: number;
}

/** Lines written per minute and process. Every event is counted, written or not. */
export const SECURITY_LOG_LIMITS = { anonymous: 60, perUser: 10, allUsers: 600 };
const WINDOW_MS = 60_000;

/** A refused second factor answers 422, not 401 or 403. */
const FAILED_PROOF: ReadonlySet<string> = new Set(['MFA_CODE_INVALID', 'STEP_UP_FAILED']);

export function isRefusal(status: number, code: string): boolean {
  return status === 401 || status === 403 || FAILED_PROOF.has(code);
}

/**
 * Refused access as a security event (ASVS 16.3): a counter for all of them and a bounded number
 * of log lines. Anonymous and signed-in requests have separate budgets, so an anonymous flood
 * neither fills the disk nor hides what an account is doing.
 */
export class SecurityEventLog {
  private readonly limiter: LocalRateLimiter;
  private counter: Counter | undefined;
  private suppressed = 0;

  constructor(now: () => number = Date.now) {
    this.limiter = new LocalRateLimiter(10_000, now);
  }

  /** Counts the event; returns the line to log, or null when over the budget. */
  record(event: RefusedAccess): SecurityLogLine | null {
    this.counter ??= metrics.getMeter('delivery-platform').createCounter('security.access_refused');
    this.counter.add(1, {
      status: event.status,
      code: event.code,
      actor: event.userId ? 'user' : 'anonymous',
    });
    const allowed = event.userId
      ? this.within(`user:${event.userId}`, SECURITY_LOG_LIMITS.perUser) &&
        this.within('users', SECURITY_LOG_LIMITS.allUsers)
      : this.within('anonymous', SECURITY_LOG_LIMITS.anonymous);
    if (!allowed) {
      this.suppressed += 1;
      return null;
    }
    const line = {
      securityEvent: 'access_refused' as const,
      ...event,
      suppressed: this.suppressed,
    };
    this.suppressed = 0;
    return line;
  }

  private within(key: string, limit: number): boolean {
    return this.limiter.hit(key, { limit, windowMs: WINDOW_MS, blockMs: WINDOW_MS }) === 0;
  }
}
