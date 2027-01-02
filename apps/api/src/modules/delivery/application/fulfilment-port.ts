import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import type { WindowView } from '../../merchants/merchants.public.js';
import type { DeliveryLegValue } from '../domain/delivery-leg.js';

/** When the customer expects the order (D-175); null for an order without an arrival time. */
export interface ArrivalDue {
  earliest: Date;
  latest: Date;
  isLate: boolean;
}

/** What the assigned courier needs for the handover (D-023: only during the assignment). */
export interface HandoverDetails {
  orderStatus: string;
  contactName: string | null;
  contactPhone: string;
  addressLabel: string;
  addressDetails: string;
  courierNotes: string | null;
  /** Instruction codes of the order (T-ORDER-017). */
  deliveryInstructions: string[];
  items: { name: string; quantity: number }[];
  /** ONLINE: paid before the store got the order; the courier collects nothing. */
  paymentMethod: 'CASH' | 'ONLINE';
  /** Which note the customer said they will pay with; null: not said. */
  customerPaysWithMinor: bigint | null;
  /** The total the customer confirmed at placement (an amendment may have lowered it since). */
  originalPayableMinor: bigint;
  /** The delivery window of an order for a later time (T-ORDER-011); null for now. */
  deliveryWindow: WindowView | null;
  arrival: ArrivalDue | null;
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
  /** For the offer: how the order is paid, what the customer said they will pay with, and the original total. */
  paysWith(
    db: TransactionClient,
    orderId: string,
  ): Promise<{
    paymentMethod: 'CASH' | 'ONLINE';
    customerPaysWithMinor: bigint | null;
    originalPayableMinor: bigint;
    deliveryWindow: WindowView | null;
    arrival: ArrivalDue | null;
  }>;
  /** For live tracking: the order's customer, and whether the order is still open. */
  trackingParties(
    db: TransactionClient,
    orderId: string,
  ): Promise<{ customerId: string; open: boolean }>;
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
  /**
   * Delivered and the payment recorded: the order becomes COMPLETED (same tx) and the books follow
   * the leg that actually delivered it, not the branch's setting (D-012, D-014).
   */
  complete(
    tx: TransactionClient,
    orderId: string,
    actorId: string | null,
    leg: DeliveryLegValue,
  ): Promise<void>;
  /** The order's merchant and confirmed delivery fee (fee ownership records, payments §4.4). */
  deliveryFee(
    db: TransactionClient,
    orderId: string,
  ): Promise<{ merchantId: string; deliveryFeeMinor: bigint; currency: string }>;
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
