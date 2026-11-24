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
import { OTP_SENDER, type OtpSender } from './otp-sender.js';
import { generateNumericCode, hmacCode } from './security-crypto.js';

/**
 * Worker-side `external` handler: generates the code, stores only its HMAC, then sends it.
 * At-least-once safe (ADR-0008): a redelivered event after a successful send is skipped
 * (send_status = SENT); after a crash mid-send a NEW code replaces the old one, so at most the
 * latest code is valid and a duplicate message is harmless.
 */
@Injectable()
export class VerificationCodeSender implements ExternalEventHandler, OnModuleInit {
  readonly kind = 'external';
  readonly consumer = 'identity.send-verification-code';
  readonly eventType = VERIFICATION_REQUESTED_EVENT;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: EventHandlerRegistry,
    @Inject(OTP_SENDER) private readonly sender: OtpSender,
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
      challenge.sendStatus === 'SENT' ||
      challenge.expiresAt.getTime() <= Date.now()
    ) {
      return;
    }
    const code = generateNumericCode(6);
    const codeHash = hmacCode(this.env.OTP_HMAC_SECRET, challenge.id, code);
    const claimed = await this.prisma.verificationChallenge.updateMany({
      where: { id: challenge.id, consumedAt: null, sendStatus: { not: 'SENT' } },
      data: { codeHash, sendStatus: 'SENDING' },
    });
    if (claimed.count !== 1) return;

    await this.sender.send({
      challengeId: challenge.id,
      channel: challenge.channel,
      target: challenge.target,
      purpose: challenge.purpose,
      code,
    });
    await this.prisma.verificationChallenge.updateMany({
      where: { id: challenge.id, codeHash },
      data: { sendStatus: 'SENT', sentAt: new Date() },
    });
  }
}
