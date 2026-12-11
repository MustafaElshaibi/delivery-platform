import type { PaymentProvider, PaymentProviderCapabilities } from './payment-provider.js';

export type PaymentCapability = keyof PaymentProviderCapabilities;
export interface PaymentRouteCandidate {
  providerId: string;
  providerKey: string;
  mode: string;
  enabled: boolean;
  method: string;
  country: string | null;
  marketId: string | null;
  currency: string | null;
  priority: number;
}

/** For a NEW attempt only. An UNKNOWN attempt remains bound to its original provider and key. */
export function orderedPaymentProviders(
  routes: readonly PaymentRouteCandidate[],
  adapters: readonly PaymentProvider[],
  input: {
    method: string;
    country: string;
    marketId: string;
    currency: string;
    mode: 'SANDBOX' | 'PRODUCTION';
    capability: PaymentCapability;
  },
): PaymentProvider[] {
  const matches = routes.filter(
    (r) =>
      r.enabled &&
      r.method === input.method &&
      r.mode === input.mode &&
      (r.country === null || r.country === input.country) &&
      (r.marketId === null || r.marketId === input.marketId) &&
      (r.currency === null || r.currency === input.currency),
  );
  const eligible = matches.flatMap((route) => {
    const adapter = adapters.find((candidate) => candidate.key === route.providerKey);
    return adapter &&
      adapter.capabilities[input.capability] &&
      !(input.mode === 'PRODUCTION' && (adapter.developmentOnly || adapter.testModeOnly))
      ? [{ route, adapter }]
      : [];
  });
  const score = (r: PaymentRouteCandidate) =>
    Number(r.marketId !== null) * 4 + Number(r.country !== null) * 2 + Number(r.currency !== null);
  const highest = Math.max(-1, ...eligible.map(({ route }) => score(route)));
  return eligible
    .filter(({ route }) => score(route) === highest)
    .sort((a, b) => a.route.priority - b.route.priority)
    .map(({ adapter }) => adapter);
}
