import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  EventHandlerRegistry,
  type TransactionalEventHandler,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { WebhookApplyService } from '../application/webhook-apply.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `payments.webhook-apply`: transactional, database only (ADR-0036 §9.4). */
@Injectable()
export class WebhookApplyHandler implements TransactionalEventHandler, OnModuleInit {
  readonly kind = 'transactional';
  readonly consumer = 'payments.webhook-apply';
  readonly eventType = 'payment.webhook_received';

  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly apply: WebhookApplyService,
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
