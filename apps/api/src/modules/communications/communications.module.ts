import { Module } from '@nestjs/common';
import { TemplatesCoreModule } from '../notifications/notifications.public.js';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { MarketQueries } from '../geo/geo.public.js';
import { EmailTemplateText } from './application/email-template-text.js';
import { MessageRouter, PROVIDER_ADAPTERS } from './application/message-router.js';
import { TransactionalEmail } from './application/transactional-email.js';
import { TransactionalSms } from './application/transactional-sms.js';
import type { ProviderAdapter } from './domain/delivery.js';
import { DevProviderAdapter } from './infrastructure/dev.adapter.js';
import { HttpSmsAdapter } from './infrastructure/httpsms.adapter.js';
import { SmtpAdapter } from './infrastructure/smtp.adapter.js';
import { TwilioAdapter } from './infrastructure/twilio.adapter.js';
import { VonageAdapter } from './infrastructure/vonage.adapter.js';
import { WhatsAppAdapter } from './infrastructure/whatsapp.adapter.js';

/** Owns communication providers, routes and delivery attempts (D-019, ADR-0026). */
@Module({
  imports: [ConfigurationCoreModule, TemplatesCoreModule],
  providers: [
    DevProviderAdapter,
    TwilioAdapter,
    VonageAdapter,
    HttpSmsAdapter,
    WhatsAppAdapter,
    SmtpAdapter,
    EmailTemplateText,
    {
      provide: PROVIDER_ADAPTERS,
      inject: [
        DevProviderAdapter,
        TwilioAdapter,
        VonageAdapter,
        HttpSmsAdapter,
        WhatsAppAdapter,
        SmtpAdapter,
      ],
      useFactory: (...adapters: ProviderAdapter[]) => adapters,
    },
    // A stateless reader of the geo module; importing GeoModule would bring its controllers.
    MarketQueries,
    MessageRouter,
    TransactionalEmail,
    TransactionalSms,
  ],
  exports: [MessageRouter, TransactionalEmail, TransactionalSms, PROVIDER_ADAPTERS],
})
export class CommunicationsModule {}
