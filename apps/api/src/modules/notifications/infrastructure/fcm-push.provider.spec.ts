import { fcmMessage, FcmPushProvider, type FcmMessagingClient } from './fcm-push.provider.js';

const message = {
  token: 't'.repeat(40),
  title: 'T',
  body: 'B',
  data: { notificationId: 'n1', type: 'ORDER_ACCEPTED' },
  idempotencyKey: 'n1:d1',
};

const withClient = (send: FcmMessagingClient['send']) =>
  new FcmPushProvider('{"project_id":"x"}', () => Promise.resolve({ send }));

describe('FcmPushProvider (against a stubbed SDK client)', () => {
  it('is inert without credentials and never builds a client', async () => {
    let built = 0;
    const provider = new FcmPushProvider(undefined, () => {
      built += 1;
      return Promise.resolve({ send: () => Promise.resolve('x') });
    });
    expect(provider.isConfigured()).toBe(false);
    expect(await provider.send(message)).toEqual({ status: 'REJECTED', code: 'NOT_CONFIGURED' });
    expect(built).toBe(0);
  });

  it('sends a notification plus the data map and returns the provider id', async () => {
    const calls: Parameters<FcmMessagingClient['send']>[0][] = [];
    const outcome = await withClient((m) => {
      calls.push(m);
      return Promise.resolve('projects/x/messages/1');
    }).send(message);
    expect(outcome).toEqual({ status: 'SENT', providerMessageId: 'projects/x/messages/1' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      token: message.token,
      notification: { title: 'T', body: 'B' },
      data: message.data,
    });
  });

  it('maps SDK error codes to outcomes', async () => {
    const fail = (code: string) =>
      withClient(() => Promise.reject(Object.assign(new Error('x'), { code }))).send(message);
    expect(await fail('messaging/registration-token-not-registered')).toEqual({
      status: 'INVALID_TOKEN',
      code: 'registration-token-not-registered',
    });
    expect((await fail('messaging/server-unavailable')).status).toBe('TRANSIENT');
    expect((await fail('messaging/invalid-argument')).status).toBe('REJECTED');
  });

  it('revokes on invalid-argument only when the response names the token', async () => {
    const answer = (text: string, field?: string) =>
      withClient(() =>
        Promise.reject(
          Object.assign(new Error(text), {
            code: 'messaging/invalid-argument',
            httpResponse: {
              status: 400,
              data: {
                error: {
                  details: [
                    { errorCode: 'INVALID_ARGUMENT' },
                    ...(field ? [{ fieldViolations: [{ field }] }] : []),
                  ],
                },
              },
            },
          }),
        ),
      ).send(message);
    const revoke = { status: 'INVALID_TOKEN', code: 'invalid-argument' };
    const keep = { status: 'REJECTED', code: 'invalid-argument' };

    expect(await answer('Invalid value', 'message.token')).toEqual(revoke);
    expect(await answer('The registration token is not a valid FCM registration token')).toEqual(
      revoke,
    );
    expect(await answer('Invalid value', 'message.android.ttl')).toEqual(keep);
    expect(await answer('Request contains an invalid argument.')).toEqual(keep);
  });

  it('treats a network failure as transient and an unreadable credential as rejected', async () => {
    expect(await withClient(() => Promise.reject(new Error('ECONNRESET'))).send(message)).toEqual({
      status: 'TRANSIENT',
      code: 'TRANSPORT_ERROR',
    });
    const broken = new FcmPushProvider('not json', () => {
      JSON.parse('not json');
      return Promise.resolve({ send: () => Promise.resolve('x') });
    });
    expect(await broken.send(message)).toEqual({ status: 'REJECTED', code: 'INVALID_CREDENTIALS' });
  });
});

describe('fcmMessage', () => {
  it('keeps the shape of an ordinary push as it was', () => {
    expect(fcmMessage(message)).toEqual({
      token: message.token,
      notification: { title: 'T', body: 'B' },
      data: message.data,
      android: { priority: 'high' },
      apns: { headers: { 'apns-priority': '10' }, payload: { aps: { sound: 'default' } } },
    });
  });

  it('gives a short-lived offer a time to live, a collapse key and no Android notification', () => {
    const built = fcmMessage(
      { ...message, ttlSeconds: 40, collapseKey: 'offer-1', androidDataOnly: true },
      1_000_000_000_000,
    );
    expect(built).not.toHaveProperty('notification');
    // firebase-admin takes the Android ttl in milliseconds, APNs an absolute Unix time.
    expect(built.android).toEqual({ priority: 'high', ttl: 40_000, collapseKey: 'offer-1' });
    expect(built.apns).toEqual({
      headers: {
        'apns-priority': '10',
        'apns-expiration': '1000000040',
        'apns-collapse-id': 'offer-1',
      },
      payload: { aps: { sound: 'default', alert: { title: 'T', body: 'B' } } },
    });
  });
});
