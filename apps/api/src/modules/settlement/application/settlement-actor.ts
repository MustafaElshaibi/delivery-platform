import { DomainError } from '../../../common/errors/domain-error.js';
import type { AppEnv } from '../../../config/env.js';

export interface Actor {
  userId: string;
  requestId?: string;
}

export const fourEyesRequired = (message: string) =>
  new DomainError('FORBIDDEN', 'FOUR_EYES_REQUIRED', message);

/** settlement-lifecycle §8.3: money does not move in production until the gate is opened. */
export function assertPayoutsEnabled(env: AppEnv): void {
  if (env.NODE_ENV === 'production' && !env.SETTLEMENT_PAYOUTS_PRODUCTION_ENABLED) {
    throw new DomainError(
      'RULE_VIOLATION',
      'PAYOUTS_DISABLED',
      'Payouts and collections are not enabled in this environment.',
    );
  }
}
