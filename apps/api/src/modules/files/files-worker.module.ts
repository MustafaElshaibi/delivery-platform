import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { UploadCleanup } from './application/upload-cleanup.js';
import { FileBytesRemoval } from './infrastructure/file-bytes-removal.js';
import { UploadCleanupJob } from './infrastructure/upload-cleanup.job.js';

/**
 * Worker side of files: removes the bytes of deleted files and what unfinished uploads leave
 * behind.
 */
@Module({
  imports: [WorkerMessagingModule],
  providers: [UploadCleanup, UploadCleanupJob, FileBytesRemoval],
})
export class FilesWorkerModule {}
