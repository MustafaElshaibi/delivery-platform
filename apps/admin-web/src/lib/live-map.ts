import type { components } from '@dp/api-client';
import {
  type BoundaryGeometry,
  type Bounds,
  boundsOf,
  decodePolyline,
  type MapArea,
  type MapPin,
  type MapRoute,
  type PinIcon,
  type PinTone,
  pointsOf,
  type Position,
} from '@dp/map-web';

/** Turns the live-map answers of the API into what is drawn and listed (ADR-0053). */
export type MapCourier = components['schemas']['MapCourierDto'];
export type MapDelivery = components['schemas']['MapDeliveryDto'];
export type MapDeliveryDetail = components['schemas']['MapDeliveryDetailDto'];
export type MapStore = components['schemas']['MapStoreDto'];

export type Selection = { type: 'courier' | 'delivery'; id: string } | null;

/** Pins carry their kind in the id: one click handler serves the whole map. */
export const pinId = (type: 'courier' | 'delivery' | 'store', id: string) => `${type}:${id}`;
export function selectionOf(id: string): Selection {
  const [type, rest] = id.split(':');
  return rest && (type === 'courier' || type === 'delivery') ? { type, id: rest } : null;
}

const VEHICLE: Record<string, PinIcon> = {
  MOTORCYCLE: 'scooter',
  CAR: 'car',
  BICYCLE: 'bicycle',
  ON_FOOT: 'walk',
};
const STORE: Record<string, PinIcon> = {
  restaurant: 'restaurant',
  home_kitchen: 'restaurant',
  bakery: 'restaurant',
  grocery: 'grocery',
  supermarket: 'grocery',
  pharmacy: 'pharmacy',
};
export const storeIcon = (icon: string): PinIcon => STORE[icon] ?? 'shop';

export function courierTone(c: Pick<MapCourier, 'state' | 'stale'>): PinTone {
  if (c.stale) return 'stale';
  return c.state === 'BUSY' ? 'busy' : c.state === 'OFFERED' ? 'offered' : 'free';
}

export const courierPins = (couriers: MapCourier[], selected: Selection): MapPin[] =>
  couriers.flatMap((c) =>
    c.position
      ? [
          {
            id: pinId('courier', c.courierId),
            shape: 'courier',
            icon: VEHICLE[c.vehicleType] ?? 'scooter',
            tone: courierTone(c),
            at: [c.position.lng, c.position.lat],
            label: c.displayName,
            selected: selected?.type === 'courier' && selected.id === c.courierId,
          } satisfies MapPin,
        ]
      : [],
  );

export const deliveryPins = (
  deliveries: MapDelivery[],
  selected: Selection,
  exact: MapDeliveryDetail | null,
): MapPin[] =>
  deliveries.map((d) => {
    const at = exact?.deliveryId === d.deliveryId ? exact.dropoff : d.dropoffArea;
    return {
      id: pinId('delivery', d.deliveryId),
      shape: 'customer',
      icon: 'home',
      tone: d.escalated ? 'alert' : 'customer',
      at: [at.lng, at.lat],
      label: `#${d.orderNumber}`,
      selected: selected?.type === 'delivery' && selected.id === d.deliveryId,
    };
  });

export const storePins = (stores: MapStore[]): MapPin[] =>
  stores.map((s) => ({
    id: pinId('store', s.id),
    shape: 'store',
    icon: storeIcon(s.icon),
    tone: s.status === 'ACTIVE' ? 'store' : 'paused',
    at: [s.lng, s.lat],
    label: s.name,
  }));

/** The part of the map each city's zones take up. */
export function cityBounds(areas: { cityId: string; boundaryJson: string }[]): Map<string, Bounds> {
  const corners = new Map<string, Position[]>();
  for (const { cityId, boundaryJson } of areas) {
    const points = pointsOf(JSON.parse(boundaryJson) as BoundaryGeometry);
    corners.set(cityId, [...(corners.get(cityId) ?? []), ...points]);
  }
  return new Map(
    [...corners].flatMap(([id, points]) => {
      const bounds = boundsOf(points);
      return bounds ? [[id, bounds] as const] : [];
    }),
  );
}

/** The city a place is in, by those bounds. */
export const cityAt = (cities: Map<string, Bounds>, [x, y]: Position): string | undefined =>
  [...cities].find(([, [w, s, e, n]]) => x >= w && x <= e && y >= s && y <= n)?.[0];

export const zoneAreas = (
  areas: { id: string; name: string; active: boolean; boundaryJson: string }[],
): MapArea[] =>
  areas.map((a) => ({
    id: a.id,
    name: a.name,
    tone: a.active ? 'zone' : 'inactive',
    boundary: JSON.parse(a.boundaryJson) as BoundaryGeometry,
  }));

/** The way to the next stop: by road when a routing provider answered, else a straight line. */
export function detailRoute(
  detail: MapDeliveryDetail | null,
  courier: MapCourier | undefined,
): MapRoute | null {
  if (!detail) return null;
  if (detail.route) return { kind: 'road', line: decodePolyline(detail.route.polyline) };
  const goods = detail.status === 'PICKED_UP' || detail.status === 'EN_ROUTE';
  const from = detail.courierId ? courier?.position : detail.pickup;
  const to = detail.courierId && !goods ? detail.pickup : detail.dropoff;
  return from
    ? {
        kind: 'straight',
        line: [
          [from.lng, from.lat],
          [to.lng, to.lat],
        ],
      }
    : null;
}

export interface Counts {
  FREE: number;
  OFFERED: number;
  BUSY: number;
  STALE: number;
  WAITING: number;
  ESCALATED: number;
}
export function countUp(couriers: MapCourier[], deliveries: MapDelivery[]): Counts {
  const counts: Counts = { FREE: 0, OFFERED: 0, BUSY: 0, STALE: 0, WAITING: 0, ESCALATED: 0 };
  for (const c of couriers) {
    counts[c.state as 'FREE' | 'OFFERED' | 'BUSY']++;
    if (c.stale) counts.STALE++;
  }
  for (const d of deliveries) {
    if (d.courierId === null) counts.WAITING++;
    if (d.escalated) counts.ESCALATED++;
  }
  return counts;
}

/** Deliveries that need a person first, then those without a courier, then the rest. */
export const byUrgency = (a: MapDelivery, b: MapDelivery): number =>
  Number(b.escalated) - Number(a.escalated) ||
  Number(a.courierId !== null) - Number(b.courierId !== null);

export const matches = (search: string, ...texts: string[]): boolean => {
  const wanted = search.trim().replace(/^#/, '').toLowerCase();
  return wanted === '' || texts.some((text) => text.toLowerCase().includes(wanted));
};
