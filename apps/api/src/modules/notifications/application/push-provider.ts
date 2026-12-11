import type { PushMessage, PushOutcome } from '../domain/push.js';

/**
 * The push channel port (T-NOTIFY-003, ADR-0039). The worker depends on this, never on an SDK.
 * Implementations: FCM (`firebase-admin`), a deterministic fake for tests, and "not configured".
 */
export abstract class PushProvider {
  /** False when no credentials exist: the delivery job records SKIPPED and sends nothing. */
  abstract isConfigured(): boolean;
  /** Never throws for a provider answer; a transport failure is a TRANSIENT outcome. */
  abstract send(message: PushMessage): Promise<PushOutcome>;
}
