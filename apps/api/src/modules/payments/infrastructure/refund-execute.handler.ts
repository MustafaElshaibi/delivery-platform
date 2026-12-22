import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  type ExternalEventHandler,
  EventHandlerRegistry,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { RefundExecutionService } from '../application/refund-execution.service.js';
import { REFUND_REQUESTED_EVENT } from '../domain/refunds.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `payments.refund-execute`: external (the provider call). Idempotent through the refund state and key. */
@Injectable()
export class RefundExecuteHandler implements ExternalEventHandler, OnModuleInit {
  readonly kind = 'external';
  readonly consumer = 'payments.refund-execute';
  readonly eventType = REFUND_REQUESTED_EVENT;

  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly execution: RefundExecutionService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RefundExecuteHandler.name);
  }

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    const id = String(event.payload.refundId ?? '');
    if (!UUID.test(id)) return;
    const result = await this.execution.execute(id);
    if (result === 'HELD') {
      this.logger.warn(
        { refundId: id },
        'Refund held: open review case, or outgoing money is held',
      );
    }
  }
}
