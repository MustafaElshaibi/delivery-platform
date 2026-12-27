import { describe, expect, it } from 'vitest';
import {
  byUrgency,
  cityAt,
  cityBounds,
  countUp,
  courierPins,
  courierTone,
  deliveryPins,
  detailRoute,
  type MapCourier,
  type MapDelivery,
  type MapDeliveryDetail,
  matches,
  pinId,
  selectionOf,
  storeIcon,
} from '../../src/lib/live-map';

const courier = (over: Partial<MapCourier> = {}) =>
  ({
    courierId: 'c1',
    displayName: 'Salem',
    vehicleType: 'CAR',
    state: 'FREE',
    stale: false,
    position: { lat: 12.78, lng: 45.03 },
    ...over,
  }) as MapCourier;
const delivery = (over: Partial<MapDelivery> = {}) =>
  ({
    deliveryId: 'd1',
    orderNumber: '12345678',
    courierId: null,
    escalated: false,
    dropoffArea: { lat: 12.791, lng: 45.012 },
    ...over,
  }) as MapDelivery;
const detail = (over: Partial<MapDeliveryDetail> = {}) =>
  ({
    deliveryId: 'd1',
    status: 'ACCEPTED',
    courierId: 'c1',
    pickup: { lat: 1, lng: 2 },
    dropoff: { lat: 3, lng: 4 },
    route: null,
    ...over,
  }) as MapDeliveryDetail;

describe('live map', () => {
  it('reads back which pin was chosen; a store is not selectable', () => {
    expect(selectionOf(pinId('courier', 'c1'))).toEqual({ type: 'courier', id: 'c1' });
    expect(selectionOf(pinId('store', 's1'))).toBeNull();
    expect(selectionOf('nonsense')).toBeNull();
  });

  it('an old position wins over the state', () => {
    expect(courierTone({ state: 'BUSY', stale: true })).toBe('stale');
    expect(courierTone({ state: 'OFFERED', stale: false })).toBe('offered');
    expect(courierTone({ state: 'FREE', stale: false })).toBe('free');
  });

  it('draws the vehicle at longitude, latitude and leaves out couriers without a position', () => {
    const pins = courierPins([courier(), courier({ courierId: 'c2', position: null })], null);
    expect(pins).toMatchObject([{ id: 'courier:c1', icon: 'car', at: [45.03, 12.78] }]);
  });

  it('shows the rounded address until the delivery is opened', () => {
    expect(deliveryPins([delivery()], null, null)[0]?.at).toEqual([45.012, 12.791]);
    expect(deliveryPins([delivery()], null, detail())[0]?.at).toEqual([4, 3]);
    expect(deliveryPins([delivery()], null, detail({ deliveryId: 'd2' }))[0]?.at).toEqual([
      45.012, 12.791,
    ]);
  });

  it('without a road route the line goes to the next stop', () => {
    const here = [45.03, 12.78];
    expect(detailRoute(detail(), courier())).toEqual({ kind: 'straight', line: [here, [2, 1]] });
    expect(detailRoute(detail({ status: 'PICKED_UP' }), courier())?.line).toEqual([here, [4, 3]]);
    expect(detailRoute(detail({ courierId: null }), undefined)?.line).toEqual([
      [2, 1],
      [4, 3],
    ]);
    expect(detailRoute(detail(), undefined)).toBeNull();
  });

  it('counts, and lists what needs a person first', () => {
    const list = [
      delivery({ deliveryId: 'assigned', courierId: 'c1' }),
      delivery({ deliveryId: 'waiting' }),
      delivery({ deliveryId: 'escalated', escalated: true }),
    ];
    expect(countUp([courier(), courier({ state: 'BUSY', stale: true })], list)).toEqual({
      FREE: 1,
      OFFERED: 0,
      BUSY: 1,
      STALE: 1,
      WAITING: 2,
      ESCALATED: 1,
    });
    expect([...list].sort(byUrgency).map((d) => d.deliveryId)).toEqual([
      'escalated',
      'waiting',
      'assigned',
    ]);
  });

  it('searches by order number with or without #, and by name', () => {
    expect(matches('#1234', '12345678')).toBe(true);
    expect(matches(' SAL', 'Salem')).toBe(true);
    expect(matches('x', 'Salem')).toBe(false);
    expect(storeIcon('grocery')).toBe('grocery');
    expect(storeIcon('something new')).toBe('shop');
  });
});

describe('cities on the live map', () => {
  const zone = (cityId: string, west: number, south: number) => ({
    cityId,
    boundaryJson: JSON.stringify({
      type: 'Polygon',
      coordinates: [
        [
          [west, south],
          [west + 1, south],
          [west + 1, south + 1],
          [west, south],
        ],
      ],
    }),
  });

  it('takes all zones of a city together and finds the city of a place', () => {
    const cities = cityBounds([
      zone('aden', 44, 12),
      zone('aden', 45, 12),
      zone('mukalla', 49, 14),
    ]);
    expect(cities.get('aden')).toEqual([44, 12, 46, 13]);
    expect(cityAt(cities, [45.5, 12.5])).toBe('aden');
    expect(cityAt(cities, [49.5, 14.5])).toBe('mukalla');
    expect(cityAt(cities, [47, 13])).toBeUndefined();
  });
});
