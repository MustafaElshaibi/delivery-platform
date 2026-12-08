import type { PaymentProvider } from '../domain/payment-provider.js';

/** Inject as PaymentProvider | null; null means electronic payments are disabled. */
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');
export type ConfiguredPaymentProvider = PaymentProvider | null;
