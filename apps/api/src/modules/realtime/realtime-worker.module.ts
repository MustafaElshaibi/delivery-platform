import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { RealtimeFanout } from './application/realtime-fanout.js';

/** Realtime, worker side (T-RT-002, ADR-0014): outbox events → socket events. */
@Module({
  imports: [WorkerMessagingModule, OrderingQueriesModule],
  providers: [RealtimeFanout],
  exports: [RealtimeFanout],
})
export class RealtimeWorkerModule {}
