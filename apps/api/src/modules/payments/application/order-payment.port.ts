import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import type { RefundAllocation } from '../domain/refunds.js';

/** What payments needs to know about a locked order (ADR-0036 §1). */
export interface LockedOrder {
  status: string;
  version: number;
  customerId: string;
  /** The order's merchant (post-completion refund allocation, P9). */
  merchantId: string;
  marketId: string;
  currency: string;
  /** Null for cash orders. */
  paymentDeadline: Date | null;
  /** The latest revision's payable, else the confirmed one (minor units). */
  effectivePayableMinor: bigint;
  /** The database clock inside this transaction. */
  now: Date;
}

/** A discounted line of a completed order: what refunding all of it would look like. */
export interface RefundLineSuggestion {
  orderItemId: string;
  quantity: number;
  refundMinor: bigint;
  allocation: RefundAllocation;
}

export type PaymentCancelReason = 'PAYMENT_FAILED' | 'PAYMENT_EXPIRED';

/**
 * Payments' view of ordering. Payments defines it, ordering implements it and registers it at
 * startup (the same pattern as `OrderFulfilmentPort`), so there is no import cycle. Every payment
 * path locks the order FIRST (global lock order: order → delivery → courier → payment → attempt).
 */
export interface OrderPaymentPort {
  /** `SELECT … FOR UPDATE` on the order row. */
  lockOrder(tx: TransactionClient, orderId: string): Promise<LockedOrder>;
  /** Orders still AWAITING_PAYMENT whose payment deadline has passed, oldest first (sweep). */
  dueForPaymentDeadline(db: TransactionClient, limit: number): Promise<string[]>;
  /** Read-only, no lock: the order's status and currency, or null when it does not exist. */
  statusOf(
    db: TransactionClient,
    orderId: string,
  ): Promise<{ status: string; currency: string } | null>;
  /** Read-only: the order's customer, or null when the order does not exist. */
  customerOf(db: TransactionClient, orderId: string): Promise<string | null>;
  /** Read-only: per line of a completed discounted order (ADR-0048); otherwise empty. */
  refundSuggestions(db: TransactionClient, orderId: string): Promise<RefundLineSuggestion[]>;
  /**
   * AWAITING_PAYMENT → PLACED in the caller's transaction: placement time and the acceptance
   * deadline from the database clock, reservations kept for good, `order.placed` emitted.
   */
  markPaid(tx: TransactionClient, orderId: string): Promise<void>;
  /** AWAITING_PAYMENT → CANCELLED (`PAYMENT_FAILED` or `PAYMENT_EXPIRED`), releasing stock. */
  cancelForPayment(
    tx: TransactionClient,
    orderId: string,
    reason: PaymentCancelReason,
  ): Promise<void>;
}

/** Holds the port registered by the ordering module (API and worker both register it). */
@Injectable()
export class OrderPaymentRegistry {
  private port: OrderPaymentPort | undefined;

  register(port: OrderPaymentPort): void {
    this.port = port;
  }

  get(): OrderPaymentPort {
    if (!this.port) throw new Error('No OrderPaymentPort registered (ordering module missing)');
    return this.port;
  }
}
