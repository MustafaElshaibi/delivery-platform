import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { type AreaShape, CityQueries, ServiceAreaQueries } from '../../geo/geo.public.js';
import { AccountDirectory } from '../../identity/identity.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { OrderParties } from '../../ordering/ordering.public.js';
import { ACTIVE_STATUSES, type DeliveryStatus } from '../domain/delivery-state.js';
import { MAX_LOCATION_AGE_MS } from '../domain/location-rules.js';
import { roundCoordinate } from '../domain/tracking.js';
import { RouteService, type RouteView } from './route.service.js';

interface Point {
  lat: number;
  lng: number;
}

/** FREE: can be offered work. OFFERED: is looking at an offer. BUSY: holds a delivery. */
export type MapCourierState = 'FREE' | 'OFFERED' | 'BUSY';

export interface MapCourier {
  courierId: string;
  displayName: string;
  vehicleType: string;
  kind: string;
  state: MapCourierState;
  /** The delivery the courier holds. */
  deliveryId: string | null;
  position: (Point & { recordedAt: Date }) | null;
  /** The position is too old for dispatch to use (D-008). */
  stale: boolean;
}

export interface MapDelivery {
  deliveryId: string;
  orderId: string;
  orderNumber: string;
  status: DeliveryStatus;
  mode: string;
  leg: string;
  storeId: string;
  storeName: string;
  courierId: string | null;
  pickup: Point;
  /** Rounded to about 100 m: the exact door is in the audited detail. */
  dropoffArea: Point;
  searchingSince: Date | null;
  escalated: boolean;
}

export interface DispatchMapView {
  couriers: MapCourier[];
  deliveries: MapDelivery[];
  /** More exist than are shown. */
  truncated: boolean;
  asOf: Date;
}

export interface MapPlacesView {
  areas: { id: string; cityId: string; name: string; active: boolean; boundary: AreaShape }[];
  stores: { id: string; name: string; status: string; icon: string; lat: number; lng: number }[];
}

export interface MapDeliveryDetail {
  deliveryId: string;
  status: DeliveryStatus;
  courierId: string | null;
  pickup: Point;
  dropoff: Point;
  /** From the courier, or from the store when nobody holds it yet, to the next stop. */
  route: RouteView | null;
}

const OPEN: readonly DeliveryStatus[] = ['SEARCHING', ...ACTIVE_STATUSES];
const MAX_ROWS = 500;
const AREA_DECIMALS = 3;

/**
 * What Operations see on the live map (ADR-0053), one market at a time. The list is asked for
 * every few seconds, so it holds no exact customer address; opening one delivery does, and is
 * audited like opening its order (D-023).
 */
@Injectable()
export class DispatchMapService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly accounts: AccountDirectory,
    private readonly merchants: MerchantQueries,
    private readonly orderRefs: OrderParties,
    private readonly areas: ServiceAreaQueries,
    private readonly cities: CityQueries,
    private readonly routes: RouteService,
  ) {}

  async live(marketId: string): Promise<DispatchMapView> {
    const now = new Date();
    const [profiles, deliveries] = await Promise.all([
      this.prisma.courierProfile.findMany({
        where: {
          marketId,
          OR: [
            { status: 'APPROVED', availability: 'AVAILABLE' },
            { assignments: { some: { status: 'ACTIVE' } } },
          ],
        },
        orderBy: { userId: 'asc' },
        take: MAX_ROWS + 1,
        select: {
          userId: true,
          vehicleType: true,
          kind: true,
          location: true,
          assignments: { where: { status: 'ACTIVE' }, select: { deliveryId: true }, take: 1 },
          offers: { where: { status: 'PENDING' }, select: { id: true }, take: 1 },
        },
      }),
      this.prisma.delivery.findMany({
        where: { marketId, status: { in: [...OPEN] } },
        orderBy: { id: 'asc' }, // the longest waiting first
        take: MAX_ROWS + 1,
      }),
    ]);
    const shown = deliveries.slice(0, MAX_ROWS);
    const couriers = profiles.slice(0, MAX_ROWS);
    const [names, storeNames, numbers] = await Promise.all([
      this.accounts.displayNames(couriers.map((c) => c.userId)),
      this.merchants.storeNames(shown.map((d) => d.storeId)),
      this.orderRefs.numbers(shown.map((d) => d.orderId)),
    ]);
    return {
      couriers: couriers.map((c) => ({
        courierId: c.userId,
        displayName: names.get(c.userId) ?? '',
        vehicleType: c.vehicleType,
        kind: c.kind,
        state: c.assignments.length > 0 ? 'BUSY' : c.offers.length > 0 ? 'OFFERED' : 'FREE',
        deliveryId: c.assignments[0]?.deliveryId ?? null,
        position: c.location && {
          lat: c.location.latitude,
          lng: c.location.longitude,
          recordedAt: c.location.recordedAt,
        },
        stale: !c.location || now.getTime() - c.location.recordedAt.getTime() > MAX_LOCATION_AGE_MS,
      })),
      deliveries: shown.map((d) => ({
        deliveryId: d.id,
        orderId: d.orderId,
        orderNumber: numbers.get(d.orderId) ?? '',
        status: d.status,
        mode: d.mode,
        leg: d.leg,
        storeId: d.storeId,
        storeName: storeNames.get(d.storeId) ?? '',
        courierId: d.courierId,
        pickup: { lat: d.pickupLat, lng: d.pickupLng },
        dropoffArea: {
          lat: roundCoordinate(d.dropoffLat, AREA_DECIMALS),
          lng: roundCoordinate(d.dropoffLng, AREA_DECIMALS),
        },
        searchingSince: d.searchingSince,
        escalated: d.escalatedAt !== null && d.status === 'SEARCHING',
      })),
      truncated: deliveries.length > MAX_ROWS || profiles.length > MAX_ROWS,
      asOf: now,
    };
  }

  /** What rarely changes: the market's service areas and branches. */
  async places(marketId: string): Promise<MapPlacesView> {
    const cities = (await this.cities.list()).filter((c) => c.marketId === marketId);
    const [areas, stores] = await Promise.all([
      this.areas.shapesInCities(cities.map((c) => c.id)),
      this.merchants.storesOnMap(marketId, 1000),
    ]);
    return {
      areas: areas.map(({ id, cityId, name, active, boundary }) => ({
        id,
        cityId,
        name,
        active,
        boundary,
      })),
      stores,
    };
  }

  async delivery(
    deliveryId: string,
    actor: { userId: string; requestId: string | null },
  ): Promise<MapDeliveryDetail> {
    const d = await this.prisma.delivery.findUnique({
      where: { id: deliveryId },
      include: { courier: { select: { vehicleType: true, location: true } } },
    });
    if (!d) {
      throw new DomainError('NOT_FOUND', 'DELIVERY_NOT_FOUND', 'This delivery does not exist.');
    }
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.userId,
      action: 'delivery.map_viewed',
      resourceType: 'delivery',
      resourceId: deliveryId,
      requestId: actor.requestId,
    });
    const pickup = { lat: d.pickupLat, lng: d.pickupLng };
    const dropoff = { lat: d.dropoffLat, lng: d.dropoffLng };
    const at = d.courier?.location;
    const goods = d.status === 'PICKED_UP' || d.status === 'EN_ROUTE';
    const ends = d.courierId
      ? at && ([{ lat: at.latitude, lng: at.longitude }, goods ? dropoff : pickup] as const)
      : ([pickup, dropoff] as const);
    return {
      deliveryId,
      status: d.status,
      courierId: d.courierId,
      pickup,
      dropoff,
      route:
        ends && OPEN.includes(d.status)
          ? await this.routes.between(ends[0], ends[1], {
              marketId: d.marketId,
              vehicleType: d.courier?.vehicleType ?? null,
            })
          : null,
    };
  }
}
