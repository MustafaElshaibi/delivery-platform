import { StaffWorkRegistry, type StaffWorkKey } from './staff-work.registry.js';

const source = (key: StaffWorkKey) => ({
  key,
  permission: 'orders.read',
  count: async () => ({ count: 0 }),
});

describe('StaffWorkRegistry', () => {
  it('lists the sources in the order of the console, whatever the order of registration', () => {
    const registry = new StaffWorkRegistry();
    registry.register(source('FAILED_JOBS'), source('TICKETS_MINE'));
    registry.register(source('ORDERS_UNANSWERED'));
    expect(registry.list().map((s) => s.key)).toEqual([
      'ORDERS_UNANSWERED',
      'TICKETS_MINE',
      'FAILED_JOBS',
    ]);
  });

  it('refuses a second source for the same work', () => {
    const registry = new StaffWorkRegistry();
    registry.register(source('TICKETS_MINE'));
    expect(() => registry.register(source('TICKETS_MINE'))).toThrow('registered twice');
  });
});
