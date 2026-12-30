import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

/**
 * Cash a courier is repaying right now, recorded but not yet confirmed (T-SETTLEMENT-008, D-173d).
 * The payments module owns those records and registers this at startup, the same pattern as
 * CourierDirectory. An adjustment never deducts the same debt from earnings.
 */
export interface DebtRepaymentsPort {
  pending(courierId: string, marketId: string, db: TransactionClient): Promise<bigint>;
}

@Injectable()
export class DebtRepayments {
  private port: DebtRepaymentsPort | undefined;

  register(port: DebtRepaymentsPort): void {
    this.port = port;
  }

  get(): DebtRepaymentsPort {
    if (!this.port) throw new Error('No DebtRepaymentsPort registered (payments module missing)');
    return this.port;
  }
}
