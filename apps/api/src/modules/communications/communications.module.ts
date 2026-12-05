import { Module } from '@nestjs/common';
import { MessageRouter, PROVIDER_ADAPTERS } from './application/message-router.js';
import { DevProviderAdapter } from './infrastructure/dev.adapter.js';

/** Owns communication providers, routes and delivery attempts (D-019, ADR-0025). */
@Module({
  providers: [
    DevProviderAdapter,
    {
      provide: PROVIDER_ADAPTERS,
      inject: [DevProviderAdapter],
      useFactory: (dev: DevProviderAdapter) => [dev],
    },
    MessageRouter,
  ],
  exports: [MessageRouter],
})
export class CommunicationsModule {}
