import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { WebhookVerifierRegistry } from '../application/webhook-verifier.registry.js';
import { FakeWebhookAdapter } from './fake-webhook-adapter.js';

/**
 * Registers the webhook adapters of the configured providers. A real provider adds its own
 * `WebhookEventAdapter` here (or registers it from its own module); the fake sandbox scheme is
 * only available when explicitly enabled and never in production.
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
  }
}
