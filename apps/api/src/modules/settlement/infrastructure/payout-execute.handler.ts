import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  type ExternalEventHandler,
  EventHandlerRegistry,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { PayoutProviderService } from '../application/payout-provider.service.js';
import { PAYOUT_EVENTS } from '../application/payout.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `settlement.payout-execute`: external (the provider call). Idempotent through the payout state
 * and its key `payout:<id>`: a redelivery after a crash calls the provider again with the same key
 * and the provider de-duplicates (X8).
 */
@Injectable()
export class PayoutExecuteHandler implements ExternalEventHandler, OnModuleInit {
  readonly kind = 'external';
  readonly consumer = 'settlement.payout-execute';
  readonly eventType = PAYOUT_EVENTS.EXECUTE_REQUESTED;

  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly provider: PayoutProviderService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PayoutExecuteHandler.name);
  }

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    const id = String(event.payload.payoutId ?? '');
    if (!UUID.test(id)) return;
    const result = await this.provider.execute(id);
    if (result === 'CANCELLED') {
      this.logger.warn(
        { payoutId: id },
        'Provider payout cancelled: its terms changed before sending',
      );
    }
  }
}
