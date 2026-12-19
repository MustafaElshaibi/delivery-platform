import { boundedProviderCall, withDeadline } from './payout-provider-call.js';

const never = () => new Promise<never>(() => undefined);

describe('provider call deadline', () => {
  it('passes an answer through', async () => {
    await expect(
      boundedProviderCall(() => Promise.resolve({ kind: 'ACCEPTED', providerRef: 'r1' }), 5),
    ).resolves.toEqual({ kind: 'ACCEPTED', providerRef: 'r1' });
  });

  it('turns a throw and a missed deadline into UNKNOWN, never into a decision', async () => {
    await expect(boundedProviderCall(() => Promise.reject(new Error('boom')), 5)).resolves.toEqual({
      kind: 'UNKNOWN',
      code: 'PROVIDER_ERROR',
    });
    await expect(boundedProviderCall(never, 0.02)).resolves.toEqual({
      kind: 'UNKNOWN',
      code: 'PROVIDER_TIMEOUT',
    });
  });

  it('rejects a status read that misses the deadline', async () => {
    await expect(withDeadline(never(), 0.02)).rejects.toThrow('PROVIDER_TIMEOUT');
    await expect(withDeadline(Promise.resolve(7), 5)).resolves.toBe(7);
  });
});
