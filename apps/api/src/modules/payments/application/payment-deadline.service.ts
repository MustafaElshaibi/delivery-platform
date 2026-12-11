import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { paymentWindowState } from '../domain/online-payment.js';
import { OnlinePaymentsService } from './online-payments.service.js';
import { OrderPaymentRegistry } from './order-payment.port.js';

export type DeadlineOutcome = 'NOT_DUE' | 'EXPIRE_REQUESTED' | 'CANCELLED' | 'NOOP';

/**
 * The payment deadline (docs/payment-lifecycle.md §4.4, D-006). PostgreSQL holds the deadline; a
 * delayed BullMQ job and a ~30 s sweep call `runDeadline`, which is safe to repeat. It locks the
 * order first, so it serializes with a capture: whichever commits first wins and the other sees
 * the new state (a capture either places the order or is recorded UNAPPLIED, never both).
 */
@Injectable()
export class PaymentDeadlineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrderPaymentRegistry,
    private readonly online: OnlinePaymentsService,
  ) {}

  async runDeadline(orderId: string): Promise<DeadlineOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const port = this.orders.get();
      let order;
      try {
        order = await port.lockOrder(tx, orderId);
      } catch (error) {
        if (error instanceof DomainError && error.code === 'ORDER_NOT_FOUND') return 'NOOP';
        throw error;
      }
      if (order.status !== 'AWAITING_PAYMENT' || !order.paymentDeadline) return 'NOOP';
      const payment = await tx.payment.findFirst({ where: { orderId, method: 'ONLINE' } });
      if (!payment) return 'NOOP';
      const state = paymentWindowState(
        order.now,
        order.paymentDeadline,
        payment.expiryGraceSeconds ?? 0,
      );
      if (state === 'OPEN') return 'NOT_DUE';
      if (state === 'CLOSED') {
        // O7: deadline + grace passed. The order is cancelled PAYMENT_EXPIRED, reservations are
        // released and the obligation expires (inside the lifecycle). A live UNKNOWN/PENDING
        // attempt keeps its state and gets a case; any later capture is recorded UNAPPLIED.
        await port.cancelForPayment(tx, orderId, 'PAYMENT_EXPIRED');
        return 'CANCELLED';
      }
      // Deadline passed, grace still running: ask the provider to end the unpaid session. If it
      // turns out paid, that capture is applied normally and the order is placed (§4.4 step 1).
      const live = await tx.paymentAttempt.findFirst({
        where: { paymentId: payment.id, status: 'REQUIRES_ACTION' },
      });
      if (live && (await this.online.requestExpire(tx, live.id))) return 'EXPIRE_REQUESTED';
      return 'NOOP';
    });
  }

  /** Sweep (~30 s): every online order past its payment deadline, oldest first. */
  async sweep(limit = 100): Promise<number> {
    const due = await this.orders.get().dueForPaymentDeadline(this.prisma, limit);
    let handled = 0;
    for (const orderId of due) {
      const outcome = await this.runDeadline(orderId);
      if (outcome === 'CANCELLED' || outcome === 'EXPIRE_REQUESTED') handled += 1;
    }
    return handled;
  }
}
