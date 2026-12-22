import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { TicketClosing } from './application/ticket-closing.service.js';
import { TicketRecords } from './application/ticket-records.js';
import { TicketCloseJob } from './infrastructure/ticket-close.job.js';

/** Worker-side support: closing resolved tickets after the reopen window. */
@Module({
  imports: [ConfigurationCoreModule],
  providers: [TicketRecords, TicketClosing, TicketCloseJob],
})
export class SupportWorkerModule {}
