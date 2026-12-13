import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';

export interface StockView {
  itemId: string;
  productId: string;
  variantId: string | null;
  onHand: number;
  reserved: number;
  available: number;
}

export interface ReservationLine {
  itemId: string;
  quantity: number;
}

const insufficient = (itemId: string) =>
  new DomainError('RULE_VIOLATION', 'INSUFFICIENT_STOCK', 'Not enough stock for an item.', [
    { field: 'itemId', issue: itemId },
  ]);
const MAX_QUANTITY = 1000;

/**
 * Tracked-stock primitives (T-INVENTORY-001/002, D-010). Every write takes the caller's
 * transaction (orders reserve atomically with order creation) and records a movement.
 *
 * Concurrency: reservations use a conditional UPDATE (`on_hand - reserved >= qty`), lines are
 * locked in a deterministic order (by item id) to avoid deadlocks, and the table CHECK
 * `reserved <= on_hand` is the backstop. Reservation deadlines follow the order (D-010): only
 * orders still awaiting payment pass `expiresAt`, and `clearDeadline` removes it on payment.
 */
@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Serialises everything that depends on a branch's inventory mode (mode switch, product
   * creation) so a product can never be created "between" a switch and miss its stock row.
   */
  async lockStore(tx: TransactionClient, storeId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'inventory-mode:' + storeId}))`;
  }

  async hasActiveReservations(tx: TransactionClient, storeId: string): Promise<boolean> {
    const n = await tx.inventoryReservation.count({
      where: { status: 'ACTIVE', item: { storeId } },
    });
    return n > 0;
  }

  /** Creates the stock row for a sellable unit if missing (idempotent). */
  async ensureItem(
    tx: TransactionClient,
    unit: { storeId: string; productId: string; variantId: string | null },
  ): Promise<void> {
    await tx.inventoryItem.createMany({ data: [unit], skipDuplicates: true });
  }

  /**
   * Stock rows for sellable units (key `productId` or `productId:variantId`), for reservations at
   * order time and availability at quote time. Units without a row are missing from the map.
   */
  async itemsFor(
    db: TransactionClient,
    storeId: string,
    units: readonly { productId: string; variantId: string | null }[],
  ): Promise<Map<string, { itemId: string; available: number }>> {
    const rows = await db.inventoryItem.findMany({
      where: { storeId, productId: { in: [...new Set(units.map((u) => u.productId))] } },
    });
    return new Map(
      rows.map((r) => [
        unitKey(r.productId, r.variantId),
        { itemId: r.id, available: r.onHand - r.reserved },
      ]),
    );
  }

  async list(storeId: string, db: TransactionClient = this.prisma): Promise<StockView[]> {
    const rows = await db.inventoryItem.findMany({
      where: { storeId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      itemId: r.id,
      productId: r.productId,
      variantId: r.variantId,
      onHand: r.onHand,
      reserved: r.reserved,
      available: r.onHand - r.reserved,
    }));
  }

  /** Manual count correction: sets on_hand; never below what is reserved. */
  async adjust(
    itemId: string,
    input: { onHand: number; reason: string; actorId: string; storeId: string },
  ): Promise<StockView> {
    if (!Number.isInteger(input.onHand) || input.onHand < 0 || input.onHand > 1_000_000) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Quantity is not valid.', [
        { field: 'onHand', issue: 'whole number, 0–1000000' },
      ]);
    }
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 300) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'A reason is required.', [
        { field: 'reason', issue: '3–300 characters' },
      ]);
    }
    return this.prisma.$transaction(async (tx) => {
      const [item] = await tx.$queryRaw<{ on_hand: number; reserved: number }[]>`
        SELECT on_hand, reserved FROM inventory_items
         WHERE id = ${itemId}::uuid AND store_id = ${input.storeId}::uuid FOR UPDATE`;
      if (!item)
        throw new DomainError('NOT_FOUND', 'INVENTORY_ITEM_NOT_FOUND', 'Stock item not found.');
      if (input.onHand < item.reserved) {
        throw new DomainError(
          'RULE_VIOLATION',
          'STOCK_BELOW_RESERVED',
          `On hand cannot be lower than the ${item.reserved} units reserved for open orders.`,
        );
      }
      const delta = input.onHand - item.on_hand;
      if (delta !== 0) {
        await tx.inventoryItem.update({
          where: { id: itemId },
          data: { onHand: input.onHand, version: { increment: 1 } },
        });
        await tx.inventoryMovement.create({
          data: {
            itemId,
            type: 'ADJUSTMENT',
            onHandDelta: delta,
            reservedDelta: 0,
            reason,
            actorId: input.actorId,
          },
        });
      }
      const after = await tx.inventoryItem.findUniqueOrThrow({ where: { id: itemId } });
      return {
        itemId,
        productId: after.productId,
        variantId: after.variantId,
        onHand: after.onHand,
        reserved: after.reserved,
        available: after.onHand - after.reserved,
      };
    });
  }

  /** Reserves every line or none (the whole transaction rolls back on INSUFFICIENT_STOCK). */
  async reserve(
    tx: TransactionClient,
    input: { orderId: string; lines: ReservationLine[]; expiresAt: Date | null },
  ): Promise<void> {
    const merged = new Map<string, number>();
    for (const l of input.lines) {
      if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > MAX_QUANTITY) {
        throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Quantity is not valid.', [
          { field: 'quantity', issue: `1–${MAX_QUANTITY}` },
        ]);
      }
      merged.set(l.itemId, (merged.get(l.itemId) ?? 0) + l.quantity);
    }
    // Deterministic lock order prevents deadlocks between concurrent multi-line orders.
    for (const itemId of [...merged.keys()].sort()) {
      const quantity = merged.get(itemId)!;
      const updated = await tx.$executeRaw`
        UPDATE inventory_items SET reserved = reserved + ${quantity}, version = version + 1, updated_at = now()
         WHERE id = ${itemId}::uuid AND on_hand - reserved >= ${quantity}`;
      if (updated !== 1) throw insufficient(itemId);
      await tx.inventoryReservation.create({
        data: { orderId: input.orderId, itemId, quantity, expiresAt: input.expiresAt },
      });
      await tx.inventoryMovement.create({
        data: {
          itemId,
          type: 'RESERVE',
          onHandDelta: 0,
          reservedDelta: quantity,
          orderId: input.orderId,
        },
      });
    }
  }

  /** Payment succeeded or the store accepted: the reservation can no longer expire (D-010). */
  async clearDeadline(tx: TransactionClient, orderId: string): Promise<void> {
    await tx.inventoryReservation.updateMany({
      where: { orderId, status: 'ACTIVE' },
      data: { expiresAt: null },
    });
  }

  /**
   * Goods still usable (rejection, expiry, early cancellation). An unpaid order closed because
   * its payment window passed ends its reservations as EXPIRED instead of RELEASED (D-010).
   */
  release(tx: TransactionClient, orderId: string, reason: string): Promise<number> {
    return this.close(tx, orderId, reason === 'PAYMENT_EXPIRED' ? 'EXPIRED' : 'RELEASED', reason);
  }

  /** Goods left the store at pickup. */
  commit(tx: TransactionClient, orderId: string): Promise<number> {
    return this.close(tx, orderId, 'COMMITTED', null);
  }

  /** Prepared, consumed or spoiled goods (explicit, with a reason). */
  writeOff(tx: TransactionClient, orderId: string, reason: string): Promise<number> {
    return this.close(tx, orderId, 'WRITTEN_OFF', reason);
  }

  /** D-015: remove part of a reserved quantity (unavailable grocery item). */
  async releasePartial(
    tx: TransactionClient,
    input: { orderId: string; itemId: string; quantity: number; reason: string },
  ): Promise<void> {
    const r = await tx.inventoryReservation.findUnique({
      where: { orderId_itemId: { orderId: input.orderId, itemId: input.itemId } },
    });
    if (!r || r.status !== 'ACTIVE' || input.quantity < 1 || input.quantity > r.quantity) {
      throw new DomainError(
        'CONFLICT',
        'RESERVATION_STATE_CONFLICT',
        'The reservation cannot be reduced by that much.',
      );
    }
    const remaining = r.quantity - input.quantity;
    const changed = await tx.inventoryReservation.updateMany({
      where: { id: r.id, status: 'ACTIVE', quantity: r.quantity },
      data: remaining === 0 ? { status: 'RELEASED' } : { quantity: remaining },
    });
    if (changed.count !== 1) {
      throw new DomainError(
        'CONFLICT',
        'RESERVATION_STATE_CONFLICT',
        'The reservation changed concurrently.',
      );
    }
    await tx.$executeRaw`UPDATE inventory_items SET reserved = reserved - ${input.quantity}, version = version + 1, updated_at = now()
                          WHERE id = ${input.itemId}::uuid`;
    await tx.inventoryMovement.create({
      data: {
        itemId: input.itemId,
        type: 'RELEASE_PARTIAL',
        onHandDelta: 0,
        reservedDelta: -input.quantity,
        reason: input.reason,
        orderId: input.orderId,
      },
    });
  }

  /**
   * Moves every ACTIVE reservation of the order to `to` with a conditional update, so a
   * concurrent commit/release cannot double-apply. Returns the number of reservations closed.
   */
  private async close(
    tx: TransactionClient,
    orderId: string,
    to: 'RELEASED' | 'EXPIRED' | 'COMMITTED' | 'WRITTEN_OFF',
    reason: string | null,
  ): Promise<number> {
    const active = await tx.inventoryReservation.findMany({
      where: { orderId, status: 'ACTIVE' },
      orderBy: { itemId: 'asc' },
    });
    // EXPIRED and RELEASED both return the goods to sale; the others take them off the shelf.
    const stockStays = to === 'RELEASED' || to === 'EXPIRED';
    // A row whose deadline has not passed on the database clock is released instead: the guard
    // would refuse EXPIRED, and a status label must never block the order cancellation.
    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    let closed = 0;
    for (const r of active) {
      const passed = r.expiresAt !== null && r.expiresAt <= clock!.now;
      const changed = await tx.inventoryReservation.updateMany({
        where: { id: r.id, status: 'ACTIVE' },
        data: { status: to === 'EXPIRED' && !passed ? 'RELEASED' : to, expiresAt: null },
      });
      if (changed.count !== 1) continue;
      const onHandDelta = stockStays ? 0 : -r.quantity;
      await tx.$executeRaw`UPDATE inventory_items
                              SET reserved = reserved - ${r.quantity}, on_hand = on_hand + ${onHandDelta},
                                  version = version + 1, updated_at = now()
                            WHERE id = ${r.itemId}::uuid`;
      await tx.inventoryMovement.create({
        data: {
          itemId: r.itemId,
          type: stockStays ? 'RELEASE' : to === 'COMMITTED' ? 'SALE' : 'WRITE_OFF',
          onHandDelta,
          reservedDelta: -r.quantity,
          reason,
          orderId,
        },
      });
      closed += 1;
    }
    return closed;
  }
}

/** Map key of a sellable unit: the product, or the product and its variant. */
export function unitKey(productId: string, variantId: string | null): string {
  return variantId ? `${productId}:${variantId}` : productId;
}
