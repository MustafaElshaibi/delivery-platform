import { type Counter, metrics } from '@opentelemetry/api';
import { LocalRateLimiter } from '../rate-limit/local-rate-limiter.js';

/**
 * The security events of the HTTP API (ASVS 16.3), documented in docs/logging.md. A new one
 * belongs there too.
 */
export type SecurityEventType =
  /** 401, 403, a failed second factor or an ownership refusal. */
  | 'access_refused'
  /** A signed-in account asked for something that does not exist for it. */
  | 'resource_not_found'
  /** Input validation refused the request. */
  | 'input_refused'
  /** A business rule or the current state refused it. */
  | 'rule_refused'
  /** An anti-automation limit refused it. */
  | 'limit_reached';

export interface RefusedRequest {
  status: number;
  code: string;
  method: string;
  /** The route template, never the requested path (which can hold ids and search terms). */
  route: string;
  userId?: string;
  sessionId?: string;
  requestId?: string;
}

export interface SecurityLogLine extends RefusedRequest {
  securityEvent: SecurityEventType;
  /** Events counted but not written since the previous line of the same budget. */
  suppressed: number;
}

/**
 * Lines written per minute and process, separately for refused access and for everything else,
 * so noise from one cannot hide the other. Every event is counted, written or not.
 */
export const SECURITY_LOG_LIMITS = { anonymous: 60, perUser: 10, allUsers: 600 };
const WINDOW_MS = 60_000;

/** A refused second factor answers 422, not 401 or 403. */
const FAILED_PROOF: ReadonlySet<string> = new Set(['MFA_CODE_INVALID', 'STEP_UP_FAILED']);

export function isRefusal(status: number, code: string): boolean {
  return status === 401 || status === 403 || FAILED_PROOF.has(code);
}

/** Which event an error answer is, or null for one that is none (a server fault, for example). */
export function securityEventOf(
  status: number,
  code: string,
  context: { ownershipRefused: boolean; signedIn: boolean },
): SecurityEventType | null {
  if (context.ownershipRefused || isRefusal(status, code)) return 'access_refused';
  if (status === 429) return 'limit_reached';
  if (status === 404) return context.signedIn ? 'resource_not_found' : null;
  if (status === 400 || status === 413 || status === 415) return 'input_refused';
  if (status === 409 || status === 422) return 'rule_refused';
  return null;
}

/**
 * Security events as two counters and a bounded number of log lines. Anonymous and signed-in
 * requests have separate budgets, so an anonymous flood neither fills the disk nor hides what an
 * account is doing.
 */
export class SecurityEventLog {
  private readonly limiter: LocalRateLimiter;
  private readonly counters = new Map<string, Counter>();
  private readonly suppressed = { access: 0, other: 0 };

  constructor(now: () => number = Date.now) {
    this.limiter = new LocalRateLimiter(10_000, now);
  }

  /** Counts the event; returns the line to log, or null when over the budget. */
  record(type: SecurityEventType, event: RefusedRequest): SecurityLogLine | null {
    const budget = type === 'access_refused' ? 'access' : 'other';
    this.counter(budget).add(1, {
      ...(budget === 'other' ? { type } : {}),
      status: event.status,
      code: event.code,
      actor: event.userId ? 'user' : 'anonymous',
    });
    const allowed = event.userId
      ? this.within(`${budget}:user:${event.userId}`, SECURITY_LOG_LIMITS.perUser) &&
        this.within(`${budget}:users`, SECURITY_LOG_LIMITS.allUsers)
      : this.within(`${budget}:anonymous`, SECURITY_LOG_LIMITS.anonymous);
    if (!allowed) {
      this.suppressed[budget] += 1;
      return null;
    }
    const line = { securityEvent: type, ...event, suppressed: this.suppressed[budget] };
    this.suppressed[budget] = 0;
    return line;
  }

  /** Created on first use, after the SDK has started. Names are literals: monitoring reads them. */
  private counter(budget: 'access' | 'other'): Counter {
    let counter = this.counters.get(budget);
    if (!counter) {
      const meter = metrics.getMeter('delivery-platform');
      counter =
        budget === 'access'
          ? meter.createCounter('security.access_refused')
          : meter.createCounter('security.request_refused');
      this.counters.set(budget, counter);
    }
    return counter;
  }

  private within(key: string, limit: number): boolean {
    return this.limiter.hit(key, { limit, windowMs: WINDOW_MS, blockMs: WINDOW_MS }) === 0;
  }
}
