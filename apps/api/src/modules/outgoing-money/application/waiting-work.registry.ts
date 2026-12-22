import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

export type WaitingKind = 'refunds' | 'payouts';
type Counter = (tx: TransactionClient) => Promise<number>;

/** The owners of the waiting work count their own tables (module boundaries). */
@Injectable()
export class OutgoingMoneyWaitingRegistry {
  private readonly counters = new Map<WaitingKind, Counter>();

  register(kind: WaitingKind, counter: Counter): void {
    this.counters.set(kind, counter);
  }

  async count(kind: WaitingKind, tx: TransactionClient): Promise<number> {
    return (await this.counters.get(kind)?.(tx)) ?? 0;
  }
}
