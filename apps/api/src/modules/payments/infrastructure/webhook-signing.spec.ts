import { signWebhookPayload, verifyWebhookSignature } from './webhook-signing.js';

describe('webhook signing helper', () => {
  const secret = 'whsec_test_secret';
  const payload = '{"id":"evt_1"}';
  const now = 1_800_000_000;
  const header = signWebhookPayload(secret, now, payload);

  it('accepts a valid signature inside the tolerance', () => {
    expect(
      verifyWebhookSignature({
        payload,
        signatureHeader: header,
        secret,
        toleranceSeconds: 300,
        nowSeconds: now + 299,
      }),
    ).toBe('VALID');
  });

  it('rejects a wrong secret, an altered body and a malformed header', () => {
    const base = { signatureHeader: header, toleranceSeconds: 300, nowSeconds: now };
    expect(verifyWebhookSignature({ ...base, payload, secret: 'other' })).toBe('INVALID');
    expect(verifyWebhookSignature({ ...base, payload: payload + ' ', secret })).toBe('INVALID');
    expect(verifyWebhookSignature({ ...base, signatureHeader: 'garbage', payload, secret })).toBe(
      'INVALID',
    );
  });

  it('rejects an old or future timestamp, and never accepts an unbounded tolerance', () => {
    const base = { payload, signatureHeader: header, secret };
    expect(verifyWebhookSignature({ ...base, toleranceSeconds: 300, nowSeconds: now + 301 })).toBe(
      'OUTSIDE_TOLERANCE',
    );
    expect(verifyWebhookSignature({ ...base, toleranceSeconds: 300, nowSeconds: now - 301 })).toBe(
      'OUTSIDE_TOLERANCE',
    );
    expect(verifyWebhookSignature({ ...base, toleranceSeconds: 0, nowSeconds: now })).toBe(
      'INVALID',
    );
    expect(verifyWebhookSignature({ ...base, toleranceSeconds: 10_000_000, nowSeconds: now })).toBe(
      'INVALID',
    );
  });
});
