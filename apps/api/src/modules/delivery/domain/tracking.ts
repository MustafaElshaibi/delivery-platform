import type { DeliveryStatus } from './delivery-state.js';
import { haversineDistance } from './location-rules.js';

/**
 * Whether, and where, a customer may see the courier (plan §16.3, policy `delivery.tracking`).
 * Pure, and the only place this is decided: the REST view and the live event both use it.
 * Privacy decides every doubt: anything not provably allowed shows no position.
 */

export type TrackingState = 'NOT_STARTED' | 'ON_THE_WAY' | 'UNAVAILABLE' | 'ENDED';
export type TrackingStart = 'PICKED_UP' | 'EN_ROUTE';

export interface TrackingRules {
  enabled: boolean;
  visibleFrom: TrackingStart;
  maxAgeSeconds: number;
  decimals: number;
}

export interface TrackedDelivery {
  status: DeliveryStatus;
  courierId: string | null;
  /** The courier's ACTIVE assignment is the delivery's current one. */
  assignmentCurrent: boolean;
  /**
   * From when this courier's fixes may be shown: the later of the pickup and the start of their
   * assignment. An earlier fix may be at another customer's door. Null when unknown.
   */
  custodySince: Date | null;
  /** ACTIVE assignments of the courier on other deliveries. */
  otherAssignments: number;
}

export interface StoredFix {
  lat: number;
  lng: number;
  recordedAt: Date;
  receivedAt: Date;
}

export interface TrackingPosition {
  lat: number;
  lng: number;
  recordedAt: Date;
}

export type TrackingDecision =
  | { state: 'ON_THE_WAY'; position: TrackingPosition }
  | { state: 'NOT_STARTED' | 'UNAVAILABLE' | 'ENDED'; position: null };

const ENDED: readonly DeliveryStatus[] = ['DELIVERED', 'FAILED', 'RETURNED', 'CANCELLED'];

const VISIBLE: Record<TrackingStart, readonly DeliveryStatus[]> = {
  PICKED_UP: ['PICKED_UP', 'EN_ROUTE'],
  EN_ROUTE: ['EN_ROUTE'],
};

const none = (state: 'NOT_STARTED' | 'UNAVAILABLE' | 'ENDED'): TrackingDecision => ({
  state,
  position: null,
});

export function roundCoordinate(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** The distance to show: from the rounded position, so it reveals nothing more precise. */
export function straightLineMetersTo(
  position: { lat: number; lng: number },
  destination: { lat: number; lng: number },
): number {
  return Math.round(haversineDistance(position, destination).meters);
}

export function decideTracking(input: {
  rules: TrackingRules;
  orderOpen: boolean;
  delivery: TrackedDelivery | null;
  /** The courier's latest accepted (unflagged) position. */
  fix: StoredFix | null;
  now: Date;
  /** A pickup point whose surroundings show no position (a branch that hides its address). */
  conceal?: { point: { lat: number; lng: number }; withinMeters: number } | null;
}): TrackingDecision {
  const { rules, delivery, fix, now } = input;
  if (!input.orderOpen || (delivery && ENDED.includes(delivery.status))) return none('ENDED');
  if (!delivery || !VISIBLE[rules.visibleFrom].includes(delivery.status)) {
    return none('NOT_STARTED');
  }
  const since = delivery.custodySince;
  if (
    !rules.enabled ||
    !delivery.courierId ||
    !delivery.assignmentCurrent ||
    delivery.otherAssignments > 0 ||
    !since ||
    !fix ||
    fix.recordedAt < since ||
    fix.receivedAt < since ||
    now.getTime() - fix.recordedAt.getTime() >= rules.maxAgeSeconds * 1000
  ) {
    return none('UNAVAILABLE');
  }
  const conceal = input.conceal;
  // "Not started" tells the app that the position appears later.
  if (conceal && haversineDistance(fix, conceal.point).meters <= conceal.withinMeters) {
    return none('NOT_STARTED');
  }
  return {
    state: 'ON_THE_WAY',
    position: {
      lat: roundCoordinate(fix.lat, rules.decimals),
      lng: roundCoordinate(fix.lng, rules.decimals),
      recordedAt: fix.recordedAt,
    },
  };
}
