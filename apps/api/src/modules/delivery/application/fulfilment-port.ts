import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

/** What the assigned courier needs for the handover (D-023: only during the assignment). */
export interface HandoverDetails {
  orderStatus: string;
  contactName: string | null;
  contactPhone: string;
  addressLabel: string;
  addressDetails: string;
  courierNotes: string | null;
  items: { name: string; quantity: number }[];
}

/**
 * What the delivery module needs from ordering, inside the delivery's own transaction
 * (order-lifecycle.md §7 rows 13–17). Ordering implements this port and registers it at startup,
 * so the dependency points one way only: ordering → delivery (AGENTS.md §2, no circular imports).
 *
 * Lock order everywhere: the order row first (`lockOrder`), then the delivery row.
 */
export interface OrderFulfilmentPort {
  /** Locks the order row (`FOR UPDATE`) and returns its status. */
  lockOrder(tx: TransactionClient, orderId: string): Promise<string>;
  handover(db: TransactionClient, orderId: string): Promise<HandoverDetails>;
  /** The order's customer (the only account that may see the delivery PIN, D-025). */
  customerOf(db: TransactionClient, orderId: string): Promise<string>;
  /**
   * The order's customer history for the PIN risk rules (D-025): whether they are established
   * (D-021, the order's market) and how many of their orders failed with one of `causes` in the
   * last `lookbackDays`.
   */
  customerRisk(
    db: TransactionClient,
    orderId: string,
    input: { causes: readonly string[]; lookbackDays: number },
  ): Promise<{ established: boolean; customerCausedFailures: number }>;
  /** Delivered and the payment recorded: the order becomes COMPLETED (same tx). */
  complete(tx: TransactionClient, orderId: string, actorId: string | null): Promise<void>;
  /** A delivery incident was resolved as failed: FULFILLMENT_FAILED (same tx, D-009). */
  fail(
    tx: TransactionClient,
    orderId: string,
    reasonCode: string,
    actorId: string | null,
  ): Promise<void>;
}

/** Holds the port registered by the ordering module. */
@Injectable()
export class FulfilmentRegistry {
  private port: OrderFulfilmentPort | undefined;

  register(port: OrderFulfilmentPort): void {
    this.port = port;
  }

  get(): OrderFulfilmentPort {
    if (!this.port) throw new Error('No OrderFulfilmentPort registered (ordering module missing)');
    return this.port;
  }
}
