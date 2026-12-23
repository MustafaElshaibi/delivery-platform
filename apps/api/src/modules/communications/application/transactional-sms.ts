import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { MessageRouter } from './message-router.js';
import { EmailDeliveryRetry } from './transactional-email.js';

/**
 * Notices by SMS over the phone chains, with the same once-only and retry rules as
 * `TransactionalEmail`. Called only by worker event handlers. A provider that sends only
 * templates (WhatsApp) refuses; with no provider at all the message ends here.
 */
@Injectable()
export class TransactionalSms {
  constructor(
    private readonly prisma: PrismaService,
    private readonly router: MessageRouter,
  ) {}

  /** `marketId`, when the caller knows it, lets that market's chain apply (ADR-0026). */
  async deliver(
    referenceId: string,
    to: string,
    purpose: string,
    text: string,
    marketId?: string,
  ): Promise<void> {
    const done = await this.prisma.messageDeliveryAttempt.count({
      where: { referenceId, outcome: { in: ['ACCEPTED', 'UNKNOWN'] } },
    });
    if (done > 0) return;
    const { retryable } = await this.router.dispatch({
      referenceId,
      channel: 'SMS',
      target: to,
      purpose,
      text,
      marketId,
    });
    if (retryable) throw new EmailDeliveryRetry();
  }
}
