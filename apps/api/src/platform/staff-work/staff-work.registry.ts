import { Injectable } from '@nestjs/common';

/** Work that waits for a member of staff, in the order the console shows it (T-WEB-018). */
export const STAFF_WORK = [
  'ORDERS_UNANSWERED',
  'ORDERS_LATE',
  'DELIVERIES_NO_COURIER',
  'DELIVERIES_CODE_LOCKED',
  'DELIVERIES_FAILED',
  'TICKETS_UNASSIGNED',
  'TICKETS_MINE',
  'STORE_APPLICATIONS',
  'COURIER_APPLICATIONS',
  'REFUND_REQUESTS',
  'CASH_REFUNDS',
  'PAYMENT_CASES',
  'CASH_DIFFERENCES',
  'COMPENSATION',
  'COURIER_ADDITIONS',
  'STATEMENTS',
  'PAYOUTS_TO_APPROVE',
  'PAYOUTS_TO_SEND',
  'PAYOUT_CASES',
  'PAYOUT_DESTINATIONS',
  'COLLECTIONS',
  'ADJUSTMENTS',
  'FAILED_JOBS',
] as const;
export type StaffWorkKey = (typeof STAFF_WORK)[number];

export interface StaffWorkCount {
  count: number;
  /** How many of them are late or blocked; left out where the work has no such state. */
  urgent?: number;
}

/**
 * One kind of waiting work, counted by the module that owns the table. The count follows the page
 * staff do the work on. Where one person prepares and another decides (four eyes), what the
 * caller prepared is not counted: they may not decide it.
 */
export interface StaffWorkSource {
  readonly key: StaffWorkKey;
  /** The permission needed to do the work, not only to see it. */
  readonly permission: string;
  count(userId: string): Promise<StaffWorkCount>;
}

/** Owning modules register their counts at startup, so no module reads another's tables. */
@Injectable()
export class StaffWorkRegistry {
  private readonly sources = new Map<StaffWorkKey, StaffWorkSource>();

  register(...sources: StaffWorkSource[]): void {
    for (const source of sources) {
      if (this.sources.has(source.key)) {
        throw new Error(`Staff work ${source.key} is registered twice`);
      }
      this.sources.set(source.key, source);
    }
  }

  /** The registered sources in the order of STAFF_WORK. */
  list(): StaffWorkSource[] {
    return STAFF_WORK.flatMap((key) => this.sources.get(key) ?? []);
  }
}
