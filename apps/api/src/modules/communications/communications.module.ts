import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { MessageRouter, PROVIDER_ADAPTERS } from './application/message-router.js';
import { TransactionalEmail } from './application/transactional-email.js';
import { DevProviderAdapter } from './infrastructure/dev.adapter.js';
import { SmtpAdapter } from './infrastructure/smtp.adapter.js';
import { TwilioAdapter } from './infrastructure/twilio.adapter.js';

/** Owns communication providers, routes and delivery attempts (D-019, ADR-0026). */
@Module({
  imports: [ConfigurationCoreModule],
  providers: [
    DevProviderAdapter,
    TwilioAdapter,
    SmtpAdapter,
    {
      provide: PROVIDER_ADAPTERS,
      inject: [DevProviderAdapter, TwilioAdapter, SmtpAdapter],
      useFactory: (dev: DevProviderAdapter, twilio: TwilioAdapter, smtp: SmtpAdapter) => [
        dev,
        twilio,
        smtp,
      ],
    },
    MessageRouter,
    TransactionalEmail,
  ],
  exports: [MessageRouter, TransactionalEmail, PROVIDER_ADAPTERS],
})
export class CommunicationsModule {}
