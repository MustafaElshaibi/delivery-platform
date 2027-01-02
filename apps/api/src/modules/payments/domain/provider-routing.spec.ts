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
    reportsFee: false,
  },
  checkConnection: async () => 'OK',
  initiate: async () => ({ kind: 'UNSUPPORTED' }),
  authorize: async () => ({ kind: 'UNSUPPORTED' }),
  capture: async () => ({ kind: 'UNSUPPORTED' }),
  status: async () => ({ kind: 'UNSUPPORTED' }),
  void: async () => ({ kind: 'UNSUPPORTED' }),
  expire: async () => ({ kind: 'UNSUPPORTED' }),
  refund: async () => ({ kind: 'UNSUPPORTED' }),
  refundStatus: async () => ({ kind: 'UNSUPPORTED' }),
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
  it('uses the most specific eligible country, market and currency scope', () => {
    const routes = [
      route('default', 0),
      route('country', 0, { country: 'YE' }),
      route('currency', 0, { country: 'YE', currency: 'YER' }),
      route('market', 0, { country: 'YE', currency: 'YER', marketId: 'aden' }),
      route('other-market', 0, { country: 'YE', currency: 'YER', marketId: 'sanaa' }),
    ];
    const adapters = routes.map((r) => adapter(r.providerKey));
    expect(orderedPaymentProviders(routes, adapters, input).map((a) => a.key)).toEqual(['market']);
    expect(
      orderedPaymentProviders(routes, adapters, { ...input, marketId: 'taiz' }).map((a) => a.key),
    ).toEqual(['currency']);
    expect(
      orderedPaymentProviders(routes, adapters, { ...input, currency: 'USD' }).map((a) => a.key),
    ).toEqual(['country']);
    expect(
      orderedPaymentProviders(routes, adapters, { ...input, country: 'SA', currency: 'SAR' }).map(
        (a) => a.key,
      ),
    ).toEqual(['default']);
  });
  it('falls back to a broader capable scope', () => {
    expect(
      orderedPaymentProviders(
        [route('capable', 0), route('incapable', 0, { country: 'YE' })],
        [adapter('capable'), adapter('incapable')],
        { ...input, capability: 'reconcile' },
      ).map((a) => a.key),
    ).toEqual(['incapable']);
    expect(
      orderedPaymentProviders(
        [route('capable', 0), route('incapable', 0, { country: 'YE' })],
        [
          adapter('capable'),
          {
            ...adapter('incapable'),
            capabilities: { ...adapter('incapable').capabilities, reconcile: false },
          },
        ],
        { ...input, capability: 'reconcile' },
      ).map((a) => a.key),
    ).toEqual(['capable']);
  });
  it('refuses test-mode-only adapters in production', () => {
    const stripe = { ...adapter('stripe'), testModeOnly: true };
    expect(
      orderedPaymentProviders([route('stripe', 0, { mode: 'PRODUCTION' })], [stripe], {
        ...input,
        mode: 'PRODUCTION',
      }),
    ).toEqual([]);
    expect(
      orderedPaymentProviders([route('stripe', 0)], [stripe], input).map((a) => a.key),
    ).toEqual(['stripe']);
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
