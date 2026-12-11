import { FakeWebhookAdapter, parseFakeEvent } from './fake-webhook-adapter.js';
import { signWebhookPayload } from './webhook-signing.js';

const adapter = new FakeWebhookAdapter();
const body = Buffer.from(
  JSON.stringify({
    id: 'evt_1',
    type: 'payment.captured',
    livemode: false,
    account: 'acct_1',
    created: 1_800_000_000,
    customer: { name: 'Ali', email: 'ali@example.com' },
    data: {
      attempt_id: 'att',
      amount_minor: '2500',
      currency: 'YER',
      payment_ref: 'pi_1',
      billing_address: 'Street 1',
    },
  }),
);

describe('fake webhook adapter', () => {
  it('verifies the exact bytes and the timestamp', () => {
    const t = 1_800_000_000;
    const header = signWebhookPayload('s3cret', t, body);
    const check = (h: string, now: number, raw = body) =>
      adapter.verify({
        rawBody: raw,
        signatureHeader: h,
        secret: 's3cret',
        toleranceSeconds: 300,
        nowSeconds: now,
      });
    expect(check(header, t)).toBe('VALID');
    expect(check(header, t + 301)).toBe('OUTSIDE_TOLERANCE');
    expect(check(header, t, Buffer.from(`${body.toString()} `))).toBe('INVALID');
    expect(check('garbage', t)).toBe('INVALID');
  });

  it('stores no personal fields and maps a capture to an observation', () => {
    const parsed = parseFakeEvent(body)!;
    expect(Object.keys(parsed.projection).sort()).toEqual([
      'amountMinor',
      'attemptId',
      'currency',
      'paymentRef',
    ]);
    const mapped = adapter.toObservation({
      eventType: parsed.eventType,
      livemode: parsed.livemode,
      accountRef: parsed.accountRef,
      projection: parsed.projection,
    });
    expect(mapped).toMatchObject({
      kind: 'OBSERVATION',
      match: { attemptId: 'att', providerPaymentRef: 'pi_1' },
      observation: { kind: 'CAPTURED', amountMinor: 2500n, currency: 'YER' },
    });
  });

  it('maps refund events to refund observations matched by our id or the provider reference', () => {
    const parsed = parseFakeEvent(
      Buffer.from(
        JSON.stringify({
          id: 'evt_r',
          type: 'refund.succeeded',
          livemode: false,
          data: { refund_id: 'rid', refund_ref: 're_1', amount_minor: '900', currency: 'YER' },
        }),
      ),
    )!;
    expect(
      adapter.toObservation({
        eventType: parsed.eventType,
        livemode: parsed.livemode,
        accountRef: parsed.accountRef,
        projection: parsed.projection,
      }),
    ).toEqual({
      kind: 'REFUND',
      match: { refundId: 'rid', providerRefundRef: 're_1' },
      observation: {
        kind: 'SUCCEEDED',
        providerRefundRef: 're_1',
        amountMinor: 900n,
        currency: 'YER',
        livemode: false,
      },
    });
  });

  it('ignores unhandled types and rejects non-events', () => {
    expect(
      adapter.toObservation({
        eventType: 'customer.created',
        livemode: false,
        accountRef: null,
        projection: {},
      }),
    ).toEqual({ kind: 'IGNORED' });
    expect(parseFakeEvent(Buffer.from('[]'))).toBeNull();
    expect(parseFakeEvent(Buffer.from('not json'))).toBeNull();
  });
});
