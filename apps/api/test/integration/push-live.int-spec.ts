import { FcmPushProvider } from '../../src/modules/notifications/infrastructure/fcm-push.provider.js';

/**
 * Optional live check of the FCM adapter (T-NOTIFY-003). Skipped, and reported as skipped, unless
 * `FIREBASE_SERVICE_ACCOUNT_JSON` is set: no Firebase project exists yet (owner production gate).
 * With a real project it proves the credential loads and that FCM refuses a made-up token
 * without the adapter reporting a success. Set `FIREBASE_TEST_DEVICE_TOKEN` to also push to a
 * real device.
 */
const json = process.env['FIREBASE_SERVICE_ACCOUNT_JSON'];
const live = json ? describe : describe.skip;

live('FCM adapter against a real Firebase project', () => {
  const provider = new FcmPushProvider(json);
  const message = (token: string) => ({
    token,
    title: 'Wassel test',
    body: 'Push adapter check',
    data: { type: 'TEST' },
    idempotencyKey: 'live-check',
  });

  it('refuses a made-up token', async () => {
    const outcome = await provider.send(message(`live-check-${'x'.repeat(60)}`));
    expect(['INVALID_TOKEN', 'REJECTED']).toContain(outcome.status);
  });

  const device = process.env['FIREBASE_TEST_DEVICE_TOKEN'];
  (device ? it : it.skip)('delivers to the configured test device', async () => {
    expect((await provider.send(message(device as string))).status).toBe('SENT');
  });
});
