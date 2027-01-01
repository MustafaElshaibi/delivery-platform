import { orderArrival } from './order-arrival.js';

const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 10, minute));
const order = {
  status: 'PREPARING' as const,
  acceptedAt: at(0),
  arrivalFromMinutes: 30,
  arrivalToMinutes: 40,
};

describe('orderArrival (D-175)', () => {
  it('counts from the acceptance', () => {
    expect(orderArrival(order, at(5))).toEqual({
      fromMinutes: 30,
      toMinutes: 40,
      earliest: at(30),
      latest: at(40),
      isLate: false,
    });
  });

  it('has minutes but no time before the store accepts', () => {
    expect(orderArrival({ ...order, status: 'PLACED', acceptedAt: null }, at(59))).toEqual({
      fromMinutes: 30,
      toMinutes: 40,
      earliest: null,
      latest: null,
      isLate: false,
    });
  });

  it('is late only after the latest time', () => {
    expect(orderArrival(order, at(40))?.isLate).toBe(false);
    expect(orderArrival(order, at(41))?.isLate).toBe(true);
  });

  it('is nothing for an ended order or one without a range', () => {
    for (const status of ['COMPLETED', 'CANCELLED', 'REJECTED', 'FULFILLMENT_FAILED'] as const) {
      expect(orderArrival({ ...order, status }, at(50))).toBeNull();
    }
    expect(
      orderArrival({ ...order, arrivalFromMinutes: null, arrivalToMinutes: null }, at(5)),
    ).toBeNull();
  });
});
