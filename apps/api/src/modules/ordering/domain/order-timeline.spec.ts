import { orderTimeline, readyAround } from './order-timeline.js';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 28, 10, minute));
const change = (toStatus: string, minute: number) => ({ toStatus, createdAt: at(minute) });
const steps = (...args: Parameters<typeof orderTimeline>) =>
  orderTimeline(...args).map((e) => e.step);

describe('orderTimeline', () => {
  it('joins the order and its delivery by time', () => {
    const entries = orderTimeline(
      [
        change('AWAITING_PAYMENT', 0),
        change('PLACED', 1),
        change('ACCEPTED', 3),
        change('PREPARING', 5),
        change('READY', 20),
        change('COMPLETED', 40),
      ],
      [
        change('PENDING', 3),
        change('SEARCHING', 4),
        change('ASSIGNED', 6),
        change('AT_STORE', 18),
        change('PICKED_UP', 22),
        change('EN_ROUTE', 23),
        change('DELIVERED', 40),
      ],
    );
    expect(entries).toEqual([
      { step: 'PLACED', at: at(1) },
      { step: 'ACCEPTED', at: at(3) },
      { step: 'PREPARING', at: at(5) },
      { step: 'COURIER_FOUND', at: at(6) },
      { step: 'COURIER_AT_STORE', at: at(18) },
      { step: 'READY', at: at(20) },
      { step: 'ON_THE_WAY', at: at(22) },
      { step: 'DELIVERED', at: at(40) },
    ]);
  });

  it('forgets a courier who gave the delivery back, and takes the next one', () => {
    const order = [change('PLACED', 1), change('ACCEPTED', 2)];
    const first = [change('SEARCHING', 3), change('ASSIGNED', 4), change('SEARCHING', 9)];
    expect(steps(order, first)).toEqual(['PLACED', 'ACCEPTED']);
    expect(orderTimeline(order, [...first, change('ASSIGNED', 12)]).at(-1)).toEqual({
      step: 'COURIER_FOUND',
      at: at(12),
    });
  });

  it.each(['REJECTED', 'EXPIRED', 'CANCELLED', 'FULFILLMENT_FAILED'])('%s ends it', (status) => {
    expect(steps([change('PLACED', 1), change(status, 2)], [])).toEqual(['PLACED', 'ENDED']);
  });

  it('keeps the usual order for steps of the same moment, and ignores unknown statuses', () => {
    expect(steps([change('ACCEPTED', 1), change('PLACED', 1), change('NEW_ONE', 2)], [])).toEqual([
      'PLACED',
      'ACCEPTED',
    ]);
  });
});

describe('readyAround', () => {
  const order = { status: 'PREPARING', acceptedAt: at(0), windowStart: null };

  it('is the acceptance plus the usual preparation time', () => {
    expect(readyAround(order, 20, at(5))).toEqual(at(20));
    expect(readyAround({ ...order, status: 'ACCEPTED' }, 20, at(5))).toEqual(at(20));
  });

  it('says nothing once it has passed, before acceptance, when ready or for a later time', () => {
    expect(readyAround(order, 20, at(20))).toBeNull();
    expect(readyAround({ ...order, status: 'PLACED', acceptedAt: null }, 20, at(5))).toBeNull();
    expect(readyAround({ ...order, status: 'READY' }, 20, at(5))).toBeNull();
    expect(readyAround({ ...order, windowStart: at(50) }, 20, at(5))).toBeNull();
    expect(readyAround(order, undefined, at(5))).toBeNull();
  });
});
