import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { TicketStore } from './infrastructure/ticket-store.js';
import { RealtimeTicketController } from './presentation/realtime-ticket.controller.js';
import { RealtimeGateway } from './presentation/realtime.gateway.js';

/**
 * Realtime, API side (T-RT-001, ADR-0014): the Socket.IO gateway and connection tickets. Events
 * are produced by the worker (RealtimeWorkerModule). Owns no tables.
 */
@Module({
  imports: [IdentityModule, MerchantsModule],
  controllers: [RealtimeTicketController],
  providers: [TicketStore, RealtimeGateway],
})
export class RealtimeModule {}
