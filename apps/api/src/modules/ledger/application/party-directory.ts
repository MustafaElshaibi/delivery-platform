import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

/**
 * What the ledger needs to know about couriers (ADR-0038: modules reach each other through ports).
 * The delivery module implements it and registers it at startup, so the dependency points one way
 * only (delivery → ledger), the same pattern as the delivery module's FulfilmentRegistry.
 */
export interface CourierDirectoryPort {
  /** The settlement market of a courier, or null when there is no such courier. */
  marketOf(userId: string, db: TransactionClient): Promise<string | null>;
  /** False for a merchant courier: their merchant pays them, never the platform (D-014). */
  paidByPlatform(userId: string, db: TransactionClient): Promise<boolean>;
}

@Injectable()
export class CourierDirectory {
  private port: CourierDirectoryPort | undefined;

  register(port: CourierDirectoryPort): void {
    this.port = port;
  }

  get(): CourierDirectoryPort {
    if (!this.port) throw new Error('No CourierDirectoryPort registered (delivery module missing)');
    return this.port;
  }
}
