import { Injectable } from '@nestjs/common';
import type { PushMessage, PushOutcome } from '../domain/push.js';
import { classifyFcmErrorCode } from '../domain/push.js';
import { PushProvider } from '../application/push-provider.js';

/** The slice of firebase-admin's `Messaging` this adapter uses (also what tests substitute). */
export interface FcmMessagingClient {
  send(message: {
    token: string;
    notification?: { title: string; body: string };
    data: Record<string, string>;
    android: { priority: 'high'; ttl?: number; collapseKey?: string };
    apns: {
      headers: Record<string, string>;
      payload: { aps: { sound: string; alert?: { title: string; body: string } } };
    };
  }): Promise<string>;
}

/** Builds the client once from the service-account JSON; separate so tests can replace it. */
export type FcmClientFactory = (serviceAccountJson: string) => Promise<FcmMessagingClient>;

const defaultFactory: FcmClientFactory = async (serviceAccountJson) => {
  // Loaded on first use: a deployment without Firebase never imports the SDK.
  const [{ cert, initializeApp }, { getMessaging }] = await Promise.all([
    import('firebase-admin/app'),
    import('firebase-admin/messaging'),
  ]);
  const app = initializeApp(
    { credential: cert(JSON.parse(serviceAccountJson) as Record<string, string>) },
    'wassel-push',
  );
  return getMessaging(app);
};

/**
 * The FCM shape of one push. Without the short-lived options it is what every notification push
 * has always sent. `android.ttl` is in milliseconds in firebase-admin; `apns-expiration` is a
 * Unix time in seconds.
 */
export function fcmMessage(
  message: PushMessage,
  now: number = Date.now(),
): Parameters<FcmMessagingClient['send']>[0] {
  const { title, body, ttlSeconds, collapseKey, androidDataOnly } = message;
  return {
    token: message.token,
    ...(androidDataOnly ? {} : { notification: { title, body } }),
    data: { ...message.data },
    android: {
      priority: 'high',
      ...(ttlSeconds === undefined ? {} : { ttl: ttlSeconds * 1000 }),
      ...(collapseKey === undefined ? {} : { collapseKey }),
    },
    apns: {
      headers: {
        'apns-priority': '10',
        ...(ttlSeconds === undefined
          ? {}
          : { 'apns-expiration': String(Math.floor(now / 1000) + ttlSeconds) }),
        ...(collapseKey === undefined ? {} : { 'apns-collapse-id': collapseKey }),
      },
      payload: {
        aps: { sound: 'default', ...(androidDataOnly ? { alert: { title, body } } : {}) },
      },
    },
  };
}

/**
 * FCM through the official `firebase-admin` SDK. The service account comes from
 * `FIREBASE_SERVICE_ACCOUNT_JSON` (a secret: never logged). Without it the provider reports
 * "not configured" and is inert. No Firebase project exists yet (owner production gate), so
 * this adapter has been checked against the SDK's types and docs only, not against live FCM.
 */
@Injectable()
export class FcmPushProvider extends PushProvider {
  private client: Promise<FcmMessagingClient> | undefined;

  constructor(
    private readonly serviceAccountJson: string | undefined,
    private readonly factory: FcmClientFactory = defaultFactory,
  ) {
    super();
  }

  isConfigured(): boolean {
    return Boolean(this.serviceAccountJson);
  }

  async send(message: PushMessage): Promise<PushOutcome> {
    if (!this.serviceAccountJson) return { status: 'REJECTED', code: 'NOT_CONFIGURED' };
    try {
      this.client ??= this.factory(this.serviceAccountJson);
      const client = await this.client;
      const id = await client.send(fcmMessage(message));
      return { status: 'SENT', providerMessageId: id };
    } catch (error) {
      // A broken credential file fails client creation: do not cache the failure forever.
      if (error instanceof SyntaxError) {
        this.client = undefined;
        return { status: 'REJECTED', code: 'INVALID_CREDENTIALS' };
      }
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && code.startsWith('messaging/')) {
        return classifyFcmErrorCode(code);
      }
      this.client = undefined;
      return { status: 'TRANSIENT', code: 'TRANSPORT_ERROR' };
    }
  }
}
