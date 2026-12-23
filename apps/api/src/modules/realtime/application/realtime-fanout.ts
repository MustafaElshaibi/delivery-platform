import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { Emitter } from '@socket.io/redis-emitter';
import { Redis } from 'ioredis';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { EventHandlerRegistry } from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { OrderParties } from '../../ordering/ordering.public.js';
import { orderIdOf, REALTIME_SOURCE_EVENTS, route } from '../domain/routing.js';

/**
 * Realtime fan-out, worker side (T-RT-002): turns outbox events into socket events through the
 * Socket.IO Redis emitter; every API instance's Redis adapter delivers them to its sockets.
 *
 * Registered as external handlers: delivery is at least once, and a duplicate socket event is
 * harmless because clients refetch over REST and ignore stale versions. Nothing here touches
 * business state.
 */
@Injectable()
export class RealtimeFanout implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RealtimeFanout.name);
  private readonly redis: Redis;
  private readonly emitter: Emitter;

  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly parties: OrderParties,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
    this.redis.on('error', () => {
      // The handler fails and BullMQ retries; nothing to do here.
    });
    this.emitter = new Emitter(this.redis, { key: env.REALTIME_CHANNEL_PREFIX });
  }

  onModuleInit(): void {
    for (const eventType of REALTIME_SOURCE_EVENTS) {
      this.registry.register({
        kind: 'external',
        consumer: `realtime.${eventType}`,
        eventType,
        handle: (event) => this.publish(event),
      });
    }
  }

  /** Publishes the socket events for one outbox event (also used by tests). */
  async publish(event: IntegrationEventJob): Promise<void> {
    const orderId = orderIdOf(event);
    const parties = orderId ? await this.parties.of(orderId) : null;
    for (const action of route(event, parties)) {
      if (action.kind === 'emit') {
        this.emitter.to(action.rooms).emit(action.event, action.payload);
      } else if (action.kind === 'leave') {
        this.emitter.in(action.rooms).socketsLeave(action.leave);
      } else {
        this.emitter.in(action.rooms).disconnectSockets(true);
      }
    }
    this.logger.debug({ eventType: event.eventType, messageId: event.messageId }, 'realtime');
  }

  /**
   * Last shutdown phase: the integration-events consumer finishes its jobs in the phase before,
   * and each of them may still publish here (test/integration/shutdown-order.int-spec.ts).
   */
  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}
