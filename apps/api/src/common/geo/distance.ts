/** Distance provenance shared by maps, delivery and coverage (D-020). Pure domain types. */
export interface StraightLineDistance {
  readonly kind: 'STRAIGHT_LINE';
  readonly meters: number;
  readonly approximate: true;
}

export interface RoadDistance {
  readonly kind: 'ROAD';
  readonly meters: number;
  readonly provider: string;
  readonly verification: {
    readonly status: 'VERIFIED' | 'UNVERIFIED';
    readonly marketId: string | null;
    readonly checkedAt: string | null;
  };
}

export type VerifiedRoadDistance = RoadDistance & {
  readonly verification: {
    readonly status: 'VERIFIED';
    readonly marketId: string;
    readonly checkedAt: string;
  };
};

export function straightLineDistance(meters: number): StraightLineDistance {
  if (!Number.isFinite(meters) || meters < 0)
    throw new RangeError('invalid straight-line distance');
  return { kind: 'STRAIGHT_LINE', meters, approximate: true };
}

/** The input type and market check are the boundary for future road-distance fee rules. */
export function verifiedRoadMeters(distance: VerifiedRoadDistance, marketId: string): number {
  if (
    distance.kind !== 'ROAD' ||
    distance.verification.status !== 'VERIFIED' ||
    !distance.provider ||
    distance.verification.marketId !== marketId ||
    !Number.isFinite(distance.meters) ||
    distance.meters < 0
  ) {
    throw new RangeError('road distance is not verified for this market');
  }
  return distance.meters;
}
