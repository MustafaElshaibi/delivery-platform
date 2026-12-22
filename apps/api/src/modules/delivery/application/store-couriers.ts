import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  type BranchRef,
  type StoreCourierPort,
  StoreCourierRegistry,
} from '../../merchants/merchants.public.js';

/**
 * Whether merchants have their own approved courier for a branch (D-014): the STORE leg needs
 * one, and a STORE_ONLY branch without one takes no orders. An ended or suspended courier never
 * counts.
 */
@Injectable()
export class StoreCouriers implements StoreCourierPort, OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: StoreCourierRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /** The branches (of those given) served by at least one approved courier of their merchant. */
  async served(
    branches: readonly BranchRef[],
    db: TransactionClient = this.prisma,
  ): Promise<Set<string>> {
    if (branches.length === 0) return new Set();
    const storeIds = branches.map((b) => b.storeId);
    const merchantIds = branches.map((b) => b.merchantId);
    const rows = await db.$queryRaw<{ storeId: string }[]>`
      SELECT want.store_id AS "storeId"
        FROM unnest(${storeIds}::uuid[], ${merchantIds}::uuid[]) AS want(store_id, merchant_id)
       WHERE EXISTS (
         SELECT 1 FROM courier_profiles cp
          WHERE cp.employer_merchant_id = want.merchant_id
            AND cp.kind = 'MERCHANT' AND cp.status = 'APPROVED' AND cp.employment_ended_at IS NULL
            AND (cp.all_branches OR EXISTS (SELECT 1 FROM courier_profile_stores s
                  WHERE s.user_id = cp.user_id AND s.store_id = want.store_id)))`;
    return new Set(rows.map((r) => r.storeId));
  }

  async serves(branch: BranchRef, db: TransactionClient = this.prisma): Promise<boolean> {
    return (await this.served([branch], db)).has(branch.storeId);
  }
}
