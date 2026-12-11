import type { PushMessage, PushOutcome } from '../domain/push.js';
import { PushProvider } from '../application/push-provider.js';

/** Token prefixes that make the fake behave like FCM does for a real token of that kind. */
export const FAKE_TOKEN = {
  unregistered: 'fake-unregistered-',
  invalid: 'fake-invalid-',
  transient: 'fake-transient-',
  rejected: 'fake-rejected-',
} as const;

/**
 * Deterministic push provider for tests and local development: records what it was given and
 * answers by token prefix. Behaviour mirrors the documented firebase-admin error codes
 * (`messaging/registration-token-not-registered`, `messaging/server-unavailable`, …); it is not
 * a recording of live FCM.
 */
export class FakePushProvider extends PushProvider {
  readonly sent: PushMessage[] = [];
  /** How many calls so far per token, to let a "transient" token succeed after N failures. */
  private readonly calls = new Map<string, number>();
  configured = true;
  /** Transient tokens succeed from this attempt on (default: never). */
  succeedFromAttempt = Number.POSITIVE_INFINITY;

  isConfigured(): boolean {
    return this.configured;
  }

  send(message: PushMessage): Promise<PushOutcome> {
    const n = (this.calls.get(message.token) ?? 0) + 1;
    this.calls.set(message.token, n);
    const t = message.token;
    if (t.startsWith(FAKE_TOKEN.unregistered)) {
      return Promise.resolve({
        status: 'INVALID_TOKEN',
        code: 'registration-token-not-registered',
      });
    }
    if (t.startsWith(FAKE_TOKEN.invalid)) {
      return Promise.resolve({ status: 'INVALID_TOKEN', code: 'invalid-registration-token' });
    }
    if (t.startsWith(FAKE_TOKEN.transient) && n < this.succeedFromAttempt) {
      return Promise.resolve({ status: 'TRANSIENT', code: 'server-unavailable' });
    }
    if (t.startsWith(FAKE_TOKEN.rejected)) {
      return Promise.resolve({ status: 'REJECTED', code: 'invalid-argument' });
    }
    this.sent.push(message);
    return Promise.resolve({ status: 'SENT', providerMessageId: `fake-${this.sent.length}` });
  }

  attemptsFor(token: string): number {
    return this.calls.get(token) ?? 0;
  }
}
