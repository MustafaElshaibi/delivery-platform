import { Injectable } from '@nestjs/common';
import { PrismaService, type TransactionClient } from '../database/prisma.service.js';

/**
 * Consumer-side idempotency (plan §13.2 step 5). Runs `effect` at most once per
 * (consumer, messageId): the marker row and the handler's DB writes commit atomically.
 * For handlers with external side effects (push/SMS), pass `messageId` to the provider as its
 * idempotency key; the marker prevents re-execution after a successful commit.
 */
@Injectable()
export class ProcessedMessages {
  constructor(private readonly prisma: PrismaService) {}

  /** @returns true if the effect ran, false if the message was already processed. */
  async runOnce(
    consumer: string,
    messageId: string,
    effect: (tx: TransactionClient) => Promise<void>,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.processedMessage.createMany({
        data: [{ consumer, messageId }],
        skipDuplicates: true,
      });
      if (inserted.count === 0) {
        return false;
      }
      await effect(tx);
      return true;
    });
  }
}
