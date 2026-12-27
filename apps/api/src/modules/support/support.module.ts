import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { DeliveryQueriesModule } from '../delivery/delivery.public.js';
import { IdentityModule } from '../identity/identity.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { RequesterTickets } from './application/requester-tickets.service.js';
import { SupportDesk } from './application/support-desk.service.js';
import { SupportOrderAccess } from './application/support-order-access.js';
import { TicketRecords } from './application/ticket-records.js';
import { AdminSupportController } from './presentation/admin-support.controller.js';
import { SupportController } from './presentation/support.controller.js';
import { SupportStaffWork } from './application/staff-work.js';

/**
 * Support (T-SUPPORT-001, ADR-0040). Owns: support_tickets, support_ticket_messages,
 * support_ticket_events. It reads other modules only through their public contracts and changes
 * nothing of theirs.
 */
@Module({
  imports: [
    ConfigurationCoreModule,
    IdentityModule,
    MerchantsModule,
    OrderingQueriesModule,
    DeliveryQueriesModule,
  ],
  controllers: [SupportController, AdminSupportController],
  providers: [RequesterTickets, SupportDesk, SupportOrderAccess, TicketRecords, SupportStaffWork],
})
export class SupportModule {}
