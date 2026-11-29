import { Module } from '@nestjs/common';
import { UploadCleanup } from './application/upload-cleanup.js';
import { UploadCleanupJob } from './infrastructure/upload-cleanup.job.js';

/** Worker side of files: removes what unfinished uploads leave behind. */
@Module({ providers: [UploadCleanup, UploadCleanupJob] })
export class FilesWorkerModule {}
