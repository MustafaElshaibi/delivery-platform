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

/** What FCM says in words when the registration token itself cannot be read. */
const BAD_TOKEN_MESSAGE = 'The registration token is not a valid FCM registration token';

/**
 * `invalid-argument` covers a bad token and a bad payload alike, and revoking on a payload bug
 * would cost every device its registration. True only when FCM's answer names the token: a
 * `google.rpc.BadRequest` violation of `message.token`, or its sentence about the token.
 * firebase-admin keeps the response body in `httpResponse.data` and its message in `message`.
 */
function blamesTheToken(error: unknown): boolean {
  const { message, httpResponse } = error as {
    message?: unknown;
    httpResponse?: {
      data?: { error?: { details?: { fieldViolations?: { field?: unknown }[] }[] } };
    };
  };
  if (message === BAD_TOKEN_MESSAGE) return true;
  const details = httpResponse?.data?.error?.details;
  return (
    Array.isArray(details) &&
    details.some(
      (d) =>
        Array.isArray(d?.fieldViolations) &&
        d.fieldViolations.some((v) => v?.field === 'message.token'),
    )
  );
}

/**
 * FCM through the official `firebase-admin` SDK. The service account comes from
 * `FIREBASE_SERVICE_ACCOUNT_JSON` (a secret: never logged). Without it the provider reports
 * "not configured" and is inert. On staging, live FCM accepted a service account and answered
 * a made-up token with `invalid-argument`; a real delivery has not been observed.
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
        if (code === 'messaging/invalid-argument' && blamesTheToken(error)) {
          return { status: 'INVALID_TOKEN', code: 'invalid-argument' };
        }
        return classifyFcmErrorCode(code);
      }
      this.client = undefined;
      return { status: 'TRANSIENT', code: 'TRANSPORT_ERROR' };
    }
  }
}
