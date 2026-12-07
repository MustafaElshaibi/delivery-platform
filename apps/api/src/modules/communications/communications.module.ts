import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { MarketQueries } from '../geo/geo.public.js';
import { MessageRouter, PROVIDER_ADAPTERS } from './application/message-router.js';
import { TransactionalEmail } from './application/transactional-email.js';
import type { ProviderAdapter } from './domain/delivery.js';
import { DevProviderAdapter } from './infrastructure/dev.adapter.js';
import { HttpSmsAdapter } from './infrastructure/httpsms.adapter.js';
import { SmtpAdapter } from './infrastructure/smtp.adapter.js';
import { TwilioAdapter } from './infrastructure/twilio.adapter.js';
import { VonageAdapter } from './infrastructure/vonage.adapter.js';

/** Owns communication providers, routes and delivery attempts (D-019, ADR-0026). */
@Module({
  imports: [ConfigurationCoreModule],
  providers: [
    DevProviderAdapter,
    TwilioAdapter,
    VonageAdapter,
    HttpSmsAdapter,
    SmtpAdapter,
    {
      provide: PROVIDER_ADAPTERS,
      inject: [DevProviderAdapter, TwilioAdapter, VonageAdapter, HttpSmsAdapter, SmtpAdapter],
      useFactory: (...adapters: ProviderAdapter[]) => adapters,
    },
    // A stateless reader of the geo module; importing GeoModule would bring its controllers.
    MarketQueries,
    MessageRouter,
    TransactionalEmail,
  ],
  exports: [MessageRouter, TransactionalEmail, PROVIDER_ADAPTERS],
})
export class CommunicationsModule {}
