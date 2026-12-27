import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { LivePublisher, RealtimeEvent, rooms } from '../../realtime/realtime.public.js';
import {
  decideTracking,
  straightLineMetersTo,
  type TrackingDecision,
  type TrackingPosition,
  type TrackingRules,
  type TrackingState,
} from '../domain/tracking.js';
import type { DeliveryStatus } from '../domain/delivery-state.js';
import { FulfilmentRegistry } from './fulfilment-port.js';
import { RouteService, type RouteView } from './route.service.js';
import {
  coarsePoint,
  HIDDEN_PICKUP_RADIUS_METERS,
  MerchantQueries,
} from '../../merchants/merchants.public.js';

interface Point {
  lat: number;
  lng: number;
}

export interface TrackingView {
  state: TrackingState;
  position: TrackingPosition | null;
  /** Only with a position, for its marker. */
  vehicleType: string | null;
  destination: Point;
  store: Point | null;
  straightLineMeters: number | null;
  /** The road from the shown (rounded) position; null without one or a routing provider. */
  route: Omit<RouteView, 'steps'> | null;
  /** A position older than this is hidden (the policy's maxAgeSeconds). */
  staleAfterSeconds: number;
  /** Do not ask again sooner than this. */
  minIntervalSeconds: number;
  /** The server's time, so a client can age a position whatever its own clock says. */
  asOf: Date;
}

const deliverySelect = {
  id: true,
  status: true,
  courierId: true,
  assignmentId: true,
  marketId: true,
  pickupLat: true,
  pickupLng: true,
  storeId: true,
} as const;

interface DeliveryRow {
  id: string;
  status: DeliveryStatus;
  courierId: string | null;
  assignmentId: string | null;
  marketId: string;
  storeId: string;
  pickupLat: number;
  pickupLng: number;
}

/**
 * The customer's view of where the order is (T-MOBILE-004, plan §16.3). Reads only: positions are
 * those the courier's reports already stored, and nothing here keeps, logs or queues one.
 */
@Injectable()
export class TrackingService {
  private readonly logger = new Logger(TrackingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyResolver,
    private readonly fulfilment: FulfilmentRegistry,
    private readonly live: LivePublisher,
    private readonly merchants: MerchantQueries,
    private readonly routes: RouteService,
  ) {}

  /** The caller has checked that the order is the customer's own. */
  async view(order: {
    orderId: string;
    marketId: string;
    open: boolean;
    destination: Point;
  }): Promise<TrackingView> {
    const delivery = await this.prisma.delivery.findFirst({
      where: { orderId: order.orderId },
      orderBy: { createdAt: 'desc' },
      select: deliverySelect,
    });
    const rules = await this.policies.require('delivery.tracking', { marketId: order.marketId });
    const now = new Date();
    const hidden = delivery ? await this.hidden(delivery.storeId) : false;
    const { state, position } = await this.decide(delivery, order.open, rules, now, hidden);
    const vehicleType =
      position && delivery?.courierId ? await this.vehicleOf(delivery.courierId) : null;
    const pickup = delivery && { lat: delivery.pickupLat, lng: delivery.pickupLng };
    return {
      state,
      position,
      vehicleType,
      destination: order.destination,
      // Rounded for a branch whose type hides its address (D-068).
      store: pickup && hidden ? coarsePoint(pickup) : pickup,
      straightLineMeters: position ? straightLineMetersTo(position, order.destination) : null,
      route: position
        ? await this.routeTo(position, order.destination, order.marketId, vehicleType)
        : null,
      staleAfterSeconds: rules.maxAgeSeconds,
      minIntervalSeconds: rules.minIntervalSeconds,
      asOf: now,
    };
  }

  private async vehicleOf(courierId: string): Promise<string | null> {
    const courier = await this.prisma.courierProfile.findUnique({
      where: { userId: courierId },
      select: { vehicleType: true },
    });
    return courier?.vehicleType ?? null;
  }

  /** From the rounded position, so the line reveals nothing more precise than the marker. */
  private async routeTo(from: Point, to: Point, marketId: string, vehicleType: string | null) {
    const route = await this.routes.between(from, to, { marketId, vehicleType });
    if (!route) return null;
    const { steps: _steps, ...line } = route;
    return line;
  }

  /** Whether this branch's place must be kept from the customer; any doubt says yes. */
  private async hidden(storeId: string): Promise<boolean> {
    try {
      return await this.merchants.hidesAddress(storeId);
    } catch (error) {
      this.logger.warn(`Store type not read, hiding: ${(error as Error).message}`);
      return true;
    }
  }

  /**
   * After a courier's accepted report: tells the customer of the delivery under way, at most once
   * per policy interval. Never rejects.
   */
  async publishPosition(courierId: string): Promise<void> {
    try {
      if (!this.live.available) return;
      // Two deliveries that could both be under way: neither is told (decideTracking).
      const delivery = await this.prisma.delivery.findFirst({
        where: { courierId, status: { in: ['PICKED_UP', 'EN_ROUTE'] } },
        select: { ...deliverySelect, orderId: true },
      });
      if (!delivery) return;
      const parties = await this.fulfilment.get().trackingParties(this.prisma, delivery.orderId);
      const rules = await this.policies.require('delivery.tracking', {
        marketId: delivery.marketId,
      });
      const hidden = await this.hidden(delivery.storeId);
      const { position } = await this.decide(delivery, parties.open, rules, new Date(), hidden);
      if (!position) return;
      if (!(await this.live.claim(`tracking:sent:${delivery.id}`, rules.minIntervalSeconds)))
        return;
      this.live.emit(rooms.user(parties.customerId), RealtimeEvent.locationUpdated, {
        orderId: delivery.orderId,
        lat: position.lat,
        lng: position.lng,
        recordedAt: position.recordedAt.toISOString(),
      });
    } catch (error) {
      // The message only: never a position, and clients still have the REST view.
      this.logger.warn(`Position not published: ${(error as Error).message}`);
    }
  }

  /** Gathers the facts for the shared rule; reads the position only when it could be shown. */
  private async decide(
    delivery: DeliveryRow | null,
    orderOpen: boolean,
    rules: TrackingRules,
    now: Date,
    hidden: boolean,
  ): Promise<TrackingDecision> {
    const courierId = delivery?.courierId ?? null;
    if (!delivery || !courierId || !['PICKED_UP', 'EN_ROUTE'].includes(delivery.status)) {
      return decideTracking({
        rules,
        orderOpen,
        delivery: delivery && {
          status: delivery.status,
          courierId,
          assignmentCurrent: false,
          custodySince: null,
          otherAssignments: 0,
        },
        fix: null,
        now,
      });
    }
    const [assignments, pickup, fix] = await Promise.all([
      this.prisma.deliveryAssignment.findMany({
        where: { courierId, status: 'ACTIVE' },
        select: { id: true, deliveryId: true, assignedAt: true },
      }),
      this.prisma.deliveryStatusHistory.findFirst({
        where: { deliveryId: delivery.id, toStatus: 'PICKED_UP' },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      this.prisma.courierLocation.findUnique({ where: { courierId } }),
    ]);
    const current = assignments.find((a) => a.id === delivery.assignmentId);
    return decideTracking({
      rules,
      orderOpen,
      delivery: {
        status: delivery.status,
        courierId,
        assignmentCurrent: current !== undefined,
        custodySince:
          current && pickup
            ? new Date(Math.max(current.assignedAt.getTime(), pickup.createdAt.getTime()))
            : null,
        otherAssignments: assignments.filter((a) => a.deliveryId !== delivery.id).length,
      },
      fix: fix && {
        lat: fix.latitude,
        lng: fix.longitude,
        recordedAt: fix.recordedAt,
        receivedAt: fix.receivedAt,
      },
      now,
      conceal: hidden
        ? {
            point: { lat: delivery.pickupLat, lng: delivery.pickupLng },
            withinMeters: HIDDEN_PICKUP_RADIUS_METERS,
          }
        : null,
    });
  }
}
