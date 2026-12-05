import { Module } from '@nestjs/common';
import { MessageRouter, PROVIDER_ADAPTERS } from './application/message-router.js';
import { DevProviderAdapter } from './infrastructure/dev.adapter.js';
import { TwilioAdapter } from './infrastructure/twilio.adapter.js';

/** Owns communication providers, routes and delivery attempts (D-019, ADR-0026). */
@Module({
  providers: [
    DevProviderAdapter,
    TwilioAdapter,
    {
      provide: PROVIDER_ADAPTERS,
      inject: [DevProviderAdapter, TwilioAdapter],
      useFactory: (dev: DevProviderAdapter, twilio: TwilioAdapter) => [dev, twilio],
    },
    MessageRouter,
  ],
  exports: [MessageRouter, PROVIDER_ADAPTERS],
})
export class CommunicationsModule {}
