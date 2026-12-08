import type { PaymentProvider } from './payment-provider.js';
import { orderedPaymentProviders, type PaymentRouteCandidate } from './provider-routing.js';

const adapter = (key: string, developmentOnly = false): PaymentProvider => ({
  key,
  developmentOnly,
  capabilities: {
    initiate: true,
    authorize: false,
    capture: false,
    status: true,
    void: false,
    refundFull: false,
    refundPartial: false,
    verifyWebhook: false,
    reconcile: true,
    settlementInfo: false,
  },
  initiate: async () => ({ kind: 'UNSUPPORTED' }),
  authorize: async () => ({ kind: 'UNSUPPORTED' }),
  capture: async () => ({ kind: 'UNSUPPORTED' }),
  status: async () => ({ kind: 'UNSUPPORTED' }),
  void: async () => ({ kind: 'UNSUPPORTED' }),
  refund: async () => ({ kind: 'UNSUPPORTED' }),
  verifyWebhook: async () => ({ kind: 'UNSUPPORTED' }),
  reconcile: async () => ({ kind: 'UNSUPPORTED' }),
});
const route = (
  providerKey: string,
  priority: number,
  overrides: Partial<PaymentRouteCandidate> = {},
): PaymentRouteCandidate => ({
  providerId: providerKey,
  providerKey,
  priority,
  mode: 'SANDBOX',
  enabled: true,
  method: 'CARD',
  country: null,
  marketId: null,
  currency: null,
  ...overrides,
});
const input = {
  method: 'CARD',
  country: 'YE',
  marketId: 'aden',
  currency: 'YER',
  mode: 'SANDBOX' as const,
  capability: 'initiate' as const,
};

describe('payment provider routing for new attempts', () => {
  it('orders the most specific matching scope', () => {
    const result = orderedPaymentProviders(
      [route('a', 0), route('b', 2, { country: 'YE' }), route('c', 1, { country: 'YE' })],
      [adapter('a'), adapter('b'), adapter('c')],
      input,
    );
    expect(result.map((a) => a.key)).toEqual(['c', 'b']);
  });
  it('filters disabled, absent and incapable adapters', () => {
    expect(
      orderedPaymentProviders(
        [route('a', 0, { enabled: false }), route('missing', 1), route('b', 2)],
        [adapter('a'), adapter('b')],
        { ...input, capability: 'capture' },
      ),
    ).toEqual([]);
  });
  it('refuses development adapters in production', () => {
    expect(
      orderedPaymentProviders([route('fake', 0, { mode: 'PRODUCTION' })], [adapter('fake', true)], {
        ...input,
        mode: 'PRODUCTION',
      }),
    ).toEqual([]);
  });
});
