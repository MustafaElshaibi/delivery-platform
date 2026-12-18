import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { WebhookVerifierRegistry } from '../application/webhook-verifier.registry.js';
import { FakeWebhookAdapter } from './fake-webhook-adapter.js';
import { StripePaymentAdapter } from './stripe/stripe-payment.adapter.js';
import { StripeWebhookAdapter } from './stripe/stripe-webhook.adapter.js';

/**
 * Registers the webhook adapters of the configured providers. A real provider adds its own
 * `WebhookEventAdapter` here (or registers it from its own module); the fake sandbox scheme is
 * only available when explicitly enabled and never in production. Stripe follows the payment
 * adapter's rule: in production only with PAYMENTS_PRODUCTION_ENABLED (and still test mode).
 */
@Injectable()
export class WebhookAdaptersBootstrap implements OnModuleInit {
  constructor(
    private readonly registry: WebhookVerifierRegistry,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  onModuleInit(): void {
    if (this.env.PAYMENT_PROVIDER === 'fake-sandbox' && this.env.NODE_ENV !== 'production') {
      this.registry.register(new FakeWebhookAdapter());
    }
    if (
      this.env.PAYMENT_PROVIDER === 'stripe' &&
      StripePaymentAdapter.registrationAllowed(
        this.env.NODE_ENV,
        this.env.PAYMENTS_PRODUCTION_ENABLED,
      )
    ) {
      this.registry.register(new StripeWebhookAdapter());
    }
  }
}
