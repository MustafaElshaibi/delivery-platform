import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  EventHandlerRegistry,
  type ExternalEventHandler,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { VERIFICATION_REQUESTED_EVENT } from '../application/verification.service.js';
import { EmailDeliveryRetry, MessageRouter } from '../../communications/communications.public.js';
import { RecipientMarkets } from '../application/recipient-markets.js';
import { generateNumericCode, hmacCode } from './security-crypto.js';

/**
 * Worker-side `external` handler: generates the code, stores only its HMAC, then sends it.
 * At-least-once safe (ADR-0008): a redelivered event after a finished send (SENT, UNKNOWN or
 * FAILED) is skipped; after a crash mid-send a NEW code replaces the old one, so at most the
 * latest code is valid and a duplicate message is harmless. Provider choice and fallback, all with
 * the same code, belong to the communications module (ADR-0026).
 */
@Injectable()
export class VerificationCodeSender implements ExternalEventHandler, OnModuleInit {
  readonly kind = 'external';
  readonly consumer = 'identity.send-verification-code';
  readonly eventType = VERIFICATION_REQUESTED_EVENT;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: EventHandlerRegistry,
    private readonly router: MessageRouter,
    private readonly recipientMarkets: RecipientMarkets,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    const challengeId = event.payload['challengeId'];
    if (typeof challengeId !== 'string') return;
    const challenge = await this.prisma.verificationChallenge.findUnique({
      where: { id: challengeId },
    });
    if (
      !challenge ||
      challenge.consumedAt ||
      (challenge.sendStatus !== 'PENDING' && challenge.sendStatus !== 'SENDING') ||
      challenge.expiresAt.getTime() <= Date.now()
    ) {
      return;
    }
    const code = generateNumericCode(6);
    const codeHash = hmacCode(this.env.OTP_HMAC_SECRET, challenge.id, code);
    const claimed = await this.prisma.verificationChallenge.updateMany({
      where: { id: challenge.id, consumedAt: null, sendStatus: { in: ['PENDING', 'SENDING'] } },
      data: { codeHash, sendStatus: 'SENDING' },
    });
    if (claimed.count !== 1) return;

    // Looked up here, not in the request, so a request behaves the same for every identifier.
    const marketId = event.payload['marketId'];
    const { result, retryable } = await this.router.dispatch({
      referenceId: challenge.id,
      channel: challenge.channel,
      target: challenge.target,
      purpose: challenge.purpose,
      code,
      marketId:
        typeof marketId === 'string' ? marketId : await this.recipientMarkets.of(challenge.userId),
    });
    // Email that was definitely not sent is retried with backoff, with a new code (ADR-0026).
    if (retryable && challenge.channel === 'EMAIL') throw new EmailDeliveryRetry();
    await this.prisma.verificationChallenge.updateMany({
      where: { id: challenge.id, codeHash },
      data: { sendStatus: result, sentAt: result === 'SENT' ? new Date() : null },
    });
  }
}
