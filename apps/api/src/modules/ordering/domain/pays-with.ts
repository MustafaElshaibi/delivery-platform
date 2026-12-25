import { DomainError } from '../../../common/errors/domain-error.js';

/** The system money maximum. No list of notes is approved, so no note values are assumed. */
const MAX_MINOR = 10n ** 15n;

const refuse = (code: string, message: string, issue: string) =>
  new DomainError('RULE_VIOLATION', code, message, [{ field: 'customerPaysWithMinor', issue }]);

/**
 * T-PAY-CASH-005: which note a cash customer says they will pay with. Null: not said. Equal to
 * the total: the exact amount. Never below the cash total the customer confirmed.
 */
export function checkPaysWith(
  value: string | null | undefined,
  order: { paymentMethod: 'CASH' | 'ONLINE'; payableMinor: bigint },
): bigint | null {
  if (value === null || value === undefined) return null;
  if (order.paymentMethod !== 'CASH') {
    throw refuse('PAYS_WITH_NOT_CASH', 'This is only asked for cash orders.', 'cash only');
  }
  const amount = BigInt(value);
  if (amount < order.payableMinor) {
    throw refuse(
      'PAYS_WITH_TOO_LOW',
      'The amount you will pay with is less than the total.',
      `at least ${order.payableMinor}`,
    );
  }
  if (amount > MAX_MINOR) {
    throw refuse('PAYS_WITH_TOO_HIGH', 'This amount is too large.', `at most ${MAX_MINOR}`);
  }
  return amount;
}
