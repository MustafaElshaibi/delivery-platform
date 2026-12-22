import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

export interface BranchRef {
  merchantId: string;
  storeId: string;
}

/**
 * Whether a merchant has its own approved courier for a branch (D-014). Couriers belong to the
 * delivery module, which implements this and registers it at startup, so the dependency points
 * one way only (delivery → merchants).
 */
export interface StoreCourierPort {
  /** The branches (of those given) with at least one approved merchant courier. */
  served(branches: readonly BranchRef[], db?: TransactionClient): Promise<Set<string>>;
}

@Injectable()
export class StoreCourierRegistry {
  private port: StoreCourierPort | undefined;

  register(port: StoreCourierPort): void {
    this.port = port;
  }

  get(): StoreCourierPort {
    if (!this.port) throw new Error('No StoreCourierPort registered (delivery module missing)');
    return this.port;
  }
}
