import type { Provider } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ConfigModule } from '../../src/config/config.module.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { LoggingModule } from '../../src/platform/logging/logging.module.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { IntegrationEventsConsumer } from '../../src/platform/messaging/integration-events.consumer.js';
import { OutboxRelayService } from '../../src/platform/messaging/outbox-relay.service.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import {
  BullMqIntegrationEventPublisher,
  INTEGRATION_EVENT_PUBLISHER,
} from '../../src/platform/messaging/publisher.js';
import { PlatformModule } from '../../src/platform/platform.module.js';

/**
 * Compiles platform + messaging providers against the REAL test database and Redis, without
 * running lifecycle hooks (the relay loop and BullMQ worker are not started automatically).
 * Connects as the restricted runtime role (DATABASE_URL), like production.
 */
export async function createIntegrationModule(
  publisher: Provider = {
    provide: INTEGRATION_EVENT_PUBLISHER,
    useClass: BullMqIntegrationEventPublisher,
  },
  extraProviders: Provider[] = [],
): Promise<TestingModule> {
  return Test.createTestingModule({
    imports: [ConfigModule, LoggingModule.forService('worker'), PlatformModule],
    providers: [
      publisher,
      EventHandlerRegistry,
      ProcessedMessages,
      OutboxRelayService,
      IntegrationEventsConsumer,
      ...extraProviders,
    ],
  }).compile();
}

/**
 * Removes rows written by tests. Uses DELETE: the runtime role intentionally has no TRUNCATE,
 * and audit_logs cannot be cleaned at all (tests use unique resource ids instead).
 */
export async function resetMessagingTables(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe('DELETE FROM outbox_messages');
  await prisma.$executeRawUnsafe('DELETE FROM processed_messages');
  await prisma.$executeRawUnsafe('DELETE FROM idempotency_records');
}
