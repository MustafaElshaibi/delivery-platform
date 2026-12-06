import { Module } from '@nestjs/common';
import { RetentionJob } from './infrastructure/retention-job.js';
import { RetentionCoreModule } from './retention-core.module.js';

/** Worker side of retention: the scheduled run. */
@Module({ imports: [RetentionCoreModule], providers: [RetentionJob] })
export class RetentionWorkerModule {}
