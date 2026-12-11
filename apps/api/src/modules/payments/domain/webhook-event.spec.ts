import { projectAllowed, webhookBackoffSeconds } from './webhook-event.js';

describe('projectAllowed', () => {
  it('keeps only allow-listed short scalars and drops everything else', () => {
    const out = projectAllowed({
      attemptId: 'a1',
      amountMinor: '1500',
      currency: 'YER',
      customerName: 'Ali Hassan',
      email: 'ali@example.com',
      address: { line1: 'x' },
      status: 'x'.repeat(201),
      failureCode: ['nope'],
      paymentRef: null,
    });
    expect(out).toEqual({
      attemptId: 'a1',
      amountMinor: '1500',
      currency: 'YER',
      paymentRef: null,
    });
  });
});

describe('webhookBackoffSeconds', () => {
  it('doubles from the base and is capped', () => {
    expect([1, 2, 3, 4].map((n) => webhookBackoffSeconds(n, 30, 100))).toEqual([30, 60, 100, 100]);
    expect(webhookBackoffSeconds(1000, 30, 1800)).toBe(1800);
  });
});
