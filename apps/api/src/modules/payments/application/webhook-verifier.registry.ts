import { Injectable } from '@nestjs/common';
import type { WebhookEventAdapter } from '../domain/webhook-event.js';

/**
 * The per-adapter webhook port (T-PAYMENT-003). An adapter registers its signature scheme and
 * event mapper here (at module init); the inbox looks it up by the provider key of the config.
 * Unknown provider keys have no verifier, so their webhooks are refused.
 */
@Injectable()
export class WebhookVerifierRegistry {
  private readonly adapters = new Map<string, WebhookEventAdapter>();

  register(adapter: WebhookEventAdapter): void {
    if (this.adapters.has(adapter.providerKey)) {
      throw new Error(`Duplicate webhook adapter "${adapter.providerKey}"`);
    }
    this.adapters.set(adapter.providerKey, adapter);
  }

  get(providerKey: string): WebhookEventAdapter | undefined {
    return this.adapters.get(providerKey);
  }
}
