import { Module } from '@nestjs/common';
import { InventoryService } from './application/inventory.service.js';

/**
 * Inventory (T-INVENTORY-001/002, D-010). Owns: inventory_items, inventory_movements
 * (append-only), inventory_reservations. Public contract: InventoryService (inventory.public.ts);
 * orders reserve/commit/release through it inside their own transactions.
 */
@Module({
  providers: [InventoryService],
  exports: [InventoryService],
})
export class InventoryModule {}
