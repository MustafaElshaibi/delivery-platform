import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { outcomeOf, type StoredPayoutEvent } from './payout-webhook-inbox.service.js';
import { PayoutProviderService } from './payout-provider.service.js';

const KEY = /^payout:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/**
 * `settlement.payout-webhook-apply` (transactional, database only): applies one stored event to its
 * payout through the same function as the worker and the status reads. Idempotent: a processed
 * event is skipped, and a repeated answer changes nothing.
 */
@Injectable()
export class PayoutWebhookApplyService {
  constructor(private readonly provider: PayoutProviderService) {}

  async process(tx: TransactionClient, eventId: string): Promise<string> {
    const rows = await tx.$queryRaw<
      { provider_key: string; payload: StoredPayoutEvent; processed_at: Date | null }[]
    >`SELECT provider_key, payload, processed_at FROM payout_webhook_events
       WHERE id = ${eventId}::uuid FOR UPDATE`;
    const event = rows[0];
    if (!event || event.processed_at) return 'SKIPPED';

    let result: string;
    const outcome = outcomeOf(event.payload);
    const payoutId = await this.payoutOf(tx, event.provider_key, event.payload);
    if (!outcome) result = 'IGNORED';
    else if (!payoutId) result = 'UNMATCHED';
    else result = await this.provider.applyOutcome(tx, payoutId, outcome, 'WEBHOOK');
    await tx.payoutWebhookEvent.update({
      where: { id: eventId, providerKey: event.provider_key },
      data: { processedAt: new Date(), outcome: result },
    });
    return result;
  }

  /** Our key names the payout; the provider's reference is the fallback. */
  private async payoutOf(
    tx: TransactionClient,
    providerKey: string,
    stored: StoredPayoutEvent,
  ): Promise<string | undefined> {
    const byKey = stored.payoutKey ? KEY.exec(stored.payoutKey)?.[1] : undefined;
    if (byKey) {
      const found = await tx.settlementPayout.findUnique({
        where: { id: byKey },
        select: { id: true },
      });
      if (found) return found.id;
    }
    const ref = stored.providerRef ?? stored.outcome?.providerRef;
    if (!ref) return undefined;
    const found = await tx.settlementPayout.findFirst({
      where: { providerKey, providerRef: ref },
      select: { id: true },
    });
    return found?.id;
  }
}
