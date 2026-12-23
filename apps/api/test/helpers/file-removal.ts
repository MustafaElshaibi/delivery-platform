import type { INestApplication } from '@nestjs/common';
import { FILE_DELETED_EVENT } from '../../src/modules/files/application/file-events.js';
import { FileBytesRemoval } from '../../src/modules/files/infrastructure/file-bytes-removal.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../../src/platform/storage/object-storage.js';

/** The events the outbox holds for a file's deletion, as the worker would receive them. */
export async function fileRemovalEvents(
  app: INestApplication,
  fileId: string,
): Promise<IntegrationEventJob[]> {
  const rows = await app.get(PrismaService).outboxMessage.findMany({
    where: { eventType: FILE_DELETED_EVENT, aggregateId: fileId },
  });
  return rows.map((r) => ({
    messageId: r.id,
    eventType: r.eventType,
    aggregateType: r.aggregateType,
    aggregateId: r.aggregateId,
    aggregateVersion: null,
    payload: r.payload as Record<string, unknown>,
    headers: {},
    occurredAt: r.createdAt.toISOString(),
  }));
}

/** The worker's handler on the app's database, with the given storage (the app's by default). */
export function fileBytesRemoval(
  app: INestApplication,
  storage = app.get<ObjectStorage>(OBJECT_STORAGE),
): FileBytesRemoval {
  return new FileBytesRemoval(app.get(PrismaService), storage, new EventHandlerRegistry());
}

/** What the worker does with a deleted file's event. API tests run no worker. */
export async function runFileRemovals(app: INestApplication, fileId: string): Promise<void> {
  const events = await fileRemovalEvents(app, fileId);
  if (events.length === 0) throw new Error(`No deletion event for file ${fileId}`);
  const handler = fileBytesRemoval(app);
  for (const event of events) await handler.handle(event);
}
