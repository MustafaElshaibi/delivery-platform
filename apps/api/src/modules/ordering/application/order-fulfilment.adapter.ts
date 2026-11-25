import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import {
  FulfilmentRegistry,
  type HandoverDetails,
  type OrderFulfilmentPort,
} from '../../delivery/delivery.public.js';
import { OrderLifecycle } from './order-lifecycle.js';

/**
 * Ordering's side of the delivery port: delivery completes or fails orders inside its own
 * transaction without importing the ordering module (dependency points ordering → delivery).
 */
@Injectable()
export class OrderFulfilmentAdapter implements OrderFulfilmentPort, OnModuleInit {
  constructor(
    private readonly registry: FulfilmentRegistry,
    private readonly lifecycle: OrderLifecycle,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async lockOrder(tx: TransactionClient, orderId: string): Promise<string> {
    const rows = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    if (!rows[0])
      throw new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');
    return rows[0].status;
  }

  async handover(db: TransactionClient, orderId: string): Promise<HandoverDetails> {
    const o = await db.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: { orderBy: { position: 'asc' } } },
    });
    return {
      orderStatus: o.status,
      contactName: o.contactName,
      contactPhone: o.contactPhone,
      addressLabel: o.addressLabel,
      addressDetails: o.addressDetails,
      courierNotes: o.courierNotes,
      items: o.items.map((i) => ({
        name: i.variantName ? `${i.productName} · ${i.variantName}` : i.productName,
        quantity: i.quantity,
      })),
    };
  }

  async complete(tx: TransactionClient, orderId: string, _actorId: string | null): Promise<void> {
    await this.lifecycle.apply(tx, {
      orderId,
      to: 'COMPLETED',
      actor: { type: 'SYSTEM', id: null },
      reasonCode: 'DELIVERED',
    });
  }

  async fail(
    tx: TransactionClient,
    orderId: string,
    reasonCode: string,
    actorId: string | null,
  ): Promise<void> {
    await this.lifecycle.apply(tx, {
      orderId,
      to: 'FULFILLMENT_FAILED',
      actor: { type: actorId ? 'SUPPORT' : 'SYSTEM', id: actorId },
      reasonCode,
    });
  }
}
