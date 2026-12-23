import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  EventHandlerRegistry,
  type ExternalEventHandler,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../../../platform/storage/object-storage.js';
import { FILE_DELETED_EVENT } from '../application/file-events.js';

/**
 * Removes the object of a DELETED file. Idempotent: the store accepts deleting an object that is
 * already gone. A file in any other state is never touched. A storage error fails the job, so
 * BullMQ retries it and parks it as usual.
 */
@Injectable()
export class FileBytesRemoval implements ExternalEventHandler, OnModuleInit {
  readonly kind = 'external';
  readonly consumer = 'files.remove-deleted-object';
  readonly eventType = FILE_DELETED_EVENT;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly registry: EventHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    const { fileId } = event.payload;
    if (typeof fileId !== 'string') return;
    const file = await this.prisma.storedFile.findUnique({
      where: { id: fileId },
      select: { status: true, isPublic: true, objectKey: true },
    });
    if (file?.status !== 'DELETED') return;
    await this.storage.delete(file.isPublic ? 'public' : 'private', file.objectKey);
  }
}
