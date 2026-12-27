import { INCIDENT_CAUSES } from '../../delivery/application/courier-delivery.service.js';
import { REJECT_REASONS } from '../../ordering/application/order-actions.js';
import { STAFF_CANCEL_REASONS } from '../../ordering/application/staff-orders.js';
import { MERCHANT_UNAVAILABLE_CANCEL_REASONS } from '../../ordering/domain/order-state.js';
import { reasonName } from './insights-words.js';

describe('words of the insights report (T-WEB-020)', () => {
  it('names every reason an order can end with, in both languages', () => {
    for (const code of [
      ...REJECT_REASONS,
      ...STAFF_CANCEL_REASONS,
      ...MERCHANT_UNAVAILABLE_CANCEL_REASONS,
      ...INCIDENT_CAUSES,
    ]) {
      expect(reasonName(code, 'en')).toMatch(/^[A-Z][a-z]/);
      expect(reasonName(code, 'ar')).toMatch(/[\u0600-\u06ff]/);
    }
    expect(reasonName('SOMETHING_NEW', 'ar')).toBe('SOMETHING_NEW');
  });
});
