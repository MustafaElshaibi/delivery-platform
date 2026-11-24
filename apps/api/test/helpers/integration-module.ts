import type { Provider } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ConfigModule } from '../../src/config/config.module.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { LoggingModule } from '../../src/platform/logging/logging.module.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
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
 */
export async function createIntegrationModule(
  publisher: Provider = {
    provide: INTEGRATION_EVENT_PUBLISHER,
    useClass: BullMqIntegrationEventPublisher,
  },
): Promise<TestingModule> {
  return Test.createTestingModule({
    imports: [ConfigModule, LoggingModule.forService('worker'), PlatformModule],
    providers: [publisher, EventHandlerRegistry, ProcessedMessages, OutboxRelayService],
  }).compile();
}

/** Removes rows written by tests from tables that allow it (audit_logs is append-only). */
export async function resetMessagingTables(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE outbox_messages, processed_messages, idempotency_records',
  );
}
