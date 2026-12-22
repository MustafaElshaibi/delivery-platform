import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { CourierDirectory } from '../../ledger/ledger.public.js';

/**
 * Tells the ledger which market a courier belongs to (its adjustments name a courier by id). The
 * delivery module registers it at startup, so the dependency points delivery → ledger only.
 */
@Injectable()
export class LedgerCourierDirectory implements OnModuleInit {
  constructor(private readonly directory: CourierDirectory) {}

  onModuleInit(): void {
    this.directory.register({
      marketOf: async (userId: string, db: TransactionClient) => {
        const courier = await db.courierProfile.findUnique({
          where: { userId },
          select: { marketId: true },
        });
        return courier?.marketId ?? null;
      },
      paidByPlatform: async (userId: string, db: TransactionClient) => {
        const courier = await db.courierProfile.findUnique({
          where: { userId },
          select: { kind: true },
        });
        return courier?.kind !== 'MERCHANT';
      },
    });
  }
}
