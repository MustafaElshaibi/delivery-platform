import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  type MapPoint,
  MapProviderResolver,
  type RouteStep,
} from '../../configuration/configuration.public.js';
import { ACTIVE_STATUSES, BEFORE_PICKUP } from '../domain/delivery-state.js';

export interface RouteView {
  /** Along the roads. For guidance only: no fee or pay uses it (D-020). */
  distanceMeters: number;
  /** Without traffic; null for a courier on foot or on a bicycle, whose speed is unknown. */
  durationSeconds: number | null;
  polyline: string;
  steps: readonly RouteStep[];
  attribution: string;
}

export interface CourierRouteView {
  target: 'STORE' | 'CUSTOMER';
  destination: MapPoint;
  /** Null when no routing provider is on or it did not answer: use the phone's maps app. */
  route: RouteView | null;
}

/** The provider's times are for motor vehicles. */
const MOTORISED: ReadonlySet<string> = new Set(['MOTORCYCLE', 'CAR']);

/** Road routes for the people around a delivery (ADR-0053). Reads only; no position is kept. */
@Injectable()
export class RouteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly maps: MapProviderResolver,
  ) {}

  async between(
    origin: MapPoint,
    destination: MapPoint,
    { marketId, vehicleType }: { marketId: string; vehicleType: string | null },
  ): Promise<RouteView | null> {
    // The city's own maps, when it lies in the delivery's market.
    const at = await this.maps.contextAt(destination);
    const context = at.marketId === marketId ? at : { marketId };
    const found = await this.maps.route(origin, destination, context);
    if (found.status !== 'ok') return null;
    const { distance, durationSeconds, polyline, steps } = found.value;
    return {
      distanceMeters: distance.meters,
      durationSeconds: vehicleType && !MOTORISED.has(vehicleType) ? null : durationSeconds,
      polyline,
      steps,
      attribution: found.credit.attribution,
    };
  }

  /** From the courier's place to where the delivery goes next. Only for their current delivery. */
  async forCourier(
    courierId: string,
    deliveryId: string,
    from: MapPoint,
  ): Promise<CourierRouteView> {
    const d = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, courierId, status: { in: [...ACTIVE_STATUSES] } },
      include: { courier: { select: { vehicleType: true } } },
    });
    if (!d) {
      throw new DomainError('NOT_FOUND', 'DELIVERY_NOT_FOUND', 'This delivery does not exist.');
    }
    const toStore = BEFORE_PICKUP.includes(d.status);
    const destination = toStore
      ? { lat: d.pickupLat, lng: d.pickupLng }
      : { lat: d.dropoffLat, lng: d.dropoffLng };
    return {
      target: toStore ? 'STORE' : 'CUSTOMER',
      destination,
      route: await this.between(from, destination, {
        marketId: d.marketId,
        vehicleType: d.courier?.vehicleType ?? null,
      }),
    };
  }
}
