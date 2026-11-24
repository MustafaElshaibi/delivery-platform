import { Module } from '@nestjs/common';
import { EventHandlerRegistry } from './event-handler.registry.js';
import { IntegrationEventsConsumer } from './integration-events.consumer.js';
import { OutboxRelayService } from './outbox-relay.service.js';
import { BullMqIntegrationEventPublisher, INTEGRATION_EVENT_PUBLISHER } from './publisher.js';
import { ProcessedMessages } from './processed-messages.js';

/** Outbox relay + BullMQ consumer. Imported only by the worker process (plan §7). */
@Module({
  providers: [
    { provide: INTEGRATION_EVENT_PUBLISHER, useClass: BullMqIntegrationEventPublisher },
    EventHandlerRegistry,
    ProcessedMessages,
    OutboxRelayService,
    IntegrationEventsConsumer,
  ],
  exports: [EventHandlerRegistry],
})
export class WorkerMessagingModule {}
