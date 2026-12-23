import { describe, expect, it } from 'vitest';
import { suggestedAllocation, type Allocation } from '../../src/lib/refunds';

const split = (merchant: string, commission: string): Allocation => ({
  merchantPayableReversalMinor: merchant,
  commissionReversalMinor: commission,
  deliveryFeeReversalMinor: '0',
  platformDiscountReversalMinor: '0',
  platformAbsorbedMinor: '0',
});
const line = (refundMinor: string, allocation: Allocation) => ({ refundMinor, allocation });

describe('the split offered for a refund proposal', () => {
  it('is that of the one line refunding this amount', () => {
    const lines = [line('900', split('810', '90')), line('500', split('450', '50'))];
    expect(suggestedAllocation(lines, '500')).toEqual(split('450', '50'));
  });

  it('is offered when equal amounts split the same way', () => {
    const lines = [line('900', split('810', '90')), line('900', split('810', '90'))];
    expect(suggestedAllocation(lines, '900')).toEqual(split('810', '90'));
  });

  it('is not offered when equal amounts split differently', () => {
    const lines = [line('900', split('810', '90')), line('900', split('900', '0'))];
    expect(suggestedAllocation(lines, '900')).toBeNull();
  });

  it('is not offered when no line refunds this amount', () => {
    expect(suggestedAllocation([line('900', split('810', '90'))], '899')).toBeNull();
    expect(suggestedAllocation([], '900')).toBeNull();
  });
});
