import { Module } from '@nestjs/common';
import { AdjustmentExpiryJob } from './infrastructure/adjustment-expiry.job.js';
import { LedgerModule } from './ledger.module.js';

/** Worker-side ledger: the adjustment proposal expiry. */
@Module({ imports: [LedgerModule], providers: [AdjustmentExpiryJob] })
export class LedgerWorkerModule {}
