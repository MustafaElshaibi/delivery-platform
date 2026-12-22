import type { AppEnv } from '../../config/env.js';
import type { KeyRing, SecretPurpose } from './secret-box.js';

/** The purposes whose key is configured directly (the outbox seal derives its own). */
export type ConfiguredPurpose = Exclude<SecretPurpose, 'outbox-seal'>;

export const KEY_VARIABLES = {
  mfa: { current: 'MFA_ENCRYPTION_KEY', previous: 'MFA_ENCRYPTION_PREVIOUS_KEYS' },
  'communication-credentials': {
    current: 'COMMUNICATION_CREDENTIALS_KEY',
    previous: 'COMMUNICATION_CREDENTIALS_PREVIOUS_KEYS',
  },
  'payout-details': { current: 'PAYOUT_DETAILS_KEY', previous: 'PAYOUT_DETAILS_PREVIOUS_KEYS' },
} as const satisfies Record<ConfiguredPurpose, { current: keyof AppEnv; previous: keyof AppEnv }>;

/** The key ring of one purpose, or undefined when this server has no key for it. */
export function keyRing(env: AppEnv, purpose: 'mfa'): KeyRing;
export function keyRing(env: AppEnv, purpose: ConfiguredPurpose): KeyRing | undefined;
export function keyRing(env: AppEnv, purpose: ConfiguredPurpose): KeyRing | undefined {
  const names = KEY_VARIABLES[purpose];
  const current = env[names.current];
  return current ? { purpose, current, previous: env[names.previous] } : undefined;
}
