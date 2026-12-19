import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import {
  EventHandlerRegistry,
  type TransactionalEventHandler,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { PAYOUT_WEBHOOK_RECEIVED } from '../domain/payout-events.js';
import { PayoutWebhookApplyService } from '../application/payout-webhook-apply.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `settlement.payout-webhook-apply`: transactional, database only. */
@Injectable()
export class PayoutWebhookApplyHandler implements TransactionalEventHandler, OnModuleInit {
  readonly kind = 'transactional';
  readonly consumer = 'settlement.payout-webhook-apply';
  readonly eventType = PAYOUT_WEBHOOK_RECEIVED;

  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly apply: PayoutWebhookApplyService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob, tx: TransactionClient): Promise<void> {
    const id = String(event.payload.webhookEventId ?? '');
    if (!UUID.test(id)) return;
    await this.apply.process(tx, id);
  }
}
