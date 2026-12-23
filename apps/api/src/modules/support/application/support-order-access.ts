import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { CourierAssignmentQueries } from '../../delivery/delivery.public.js';
import { MembershipAccess, type MemberPrincipal } from '../../merchants/merchants.public.js';
import { OrderParties, type OrderReferenceView } from '../../ordering/ordering.public.js';

/** The applications a ticket can belong to (DC-002); staff are not requesters. */
export const REQUESTER_APPS = ['CUSTOMER_APP', 'COURIER_APP', 'MERCHANT_WEB'] as const;
export type RequesterApp = (typeof REQUESTER_APPS)[number];

/** The same answer for a missing order and for someone else's: ids cannot be probed. */
export const orderNotFound = () =>
  new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'Order not found.');

/**
 * Whether an order is the requester's to open a ticket about, per application: a customer's own
 * order, an order of a branch in the merchant member's scope, or an order the courier was
 * assigned to. Only the public contracts of ordering, merchants and delivery are used.
 */
@Injectable()
export class SupportOrderAccess {
  constructor(
    private readonly orders: OrderParties,
    private readonly members: MembershipAccess,
    private readonly assignments: CourierAssignmentQueries,
  ) {}

  /** For staff: the order must exist. */
  async require(orderId: string, db: TransactionClient): Promise<OrderReferenceView> {
    const order = await this.orders.reference(orderId, db);
    if (!order) throw orderNotFound();
    return order;
  }

  /** For a requester: the order must exist and be theirs in this application (else 404). */
  async requireOwn(
    who: MemberPrincipal & { app: RequesterApp },
    orderId: string,
    db: TransactionClient,
  ): Promise<OrderReferenceView> {
    const order = await this.require(orderId, db);
    if (who.app !== 'MERCHANT_WEB') {
      if (!(await this.relates(who.userId, who.app, order, db))) throw orderNotFound();
      return order;
    }
    try {
      // The member's own act, so the member rules apply. Reading is enough: a suspended
      // merchant may still ask for help.
      await this.members.forStore(
        who,
        order.storeId,
        'orders.handle',
        { write: false, notFound: orderNotFound },
        db,
      );
    } catch (error) {
      if (error instanceof DomainError) throw orderNotFound();
      throw error;
    }
    return order;
  }

  /** Whether the order concerns another account, for staff opening a ticket for them. */
  async relates(
    userId: string,
    app: RequesterApp,
    order: OrderReferenceView,
    db: TransactionClient,
  ): Promise<boolean> {
    switch (app) {
      case 'CUSTOMER_APP':
        return order.customerId === userId;
      case 'COURIER_APP':
        return this.assignments.wasAssigned(order.orderId, userId, db);
      case 'MERCHANT_WEB':
        return this.members.relatesToStore(userId, order.storeId, 'orders.handle', db);
    }
  }
}
