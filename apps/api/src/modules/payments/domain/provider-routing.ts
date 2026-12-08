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
  const score = (r: PaymentRouteCandidate) =>
    Number(r.marketId !== null) * 4 + Number(r.country !== null) * 2 + Number(r.currency !== null);
  const highest = Math.max(-1, ...matches.map(score));
  return matches
    .filter((r) => score(r) === highest)
    .sort((a, b) => a.priority - b.priority)
    .flatMap((r) => {
      const adapter = adapters.find((a) => a.key === r.providerKey);
      return adapter &&
        adapter.capabilities[input.capability] &&
        !(input.mode === 'PRODUCTION' && adapter.developmentOnly)
        ? [adapter]
        : [];
    });
}
