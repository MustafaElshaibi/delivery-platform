import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import type { EmailTemplate } from '../domain/email-templates.js';
import { MessageRouter } from './message-router.js';

/** Thrown so the job queue retries with backoff. Carries no address and no content. */
export class EmailDeliveryRetry extends Error {
  constructor() {
    super('Email not sent yet; the job will be retried');
    this.name = 'EmailDeliveryRetry';
  }
}

/**
 * The provider-independent transactional email port (T-NOTIFY-004). Called only by worker event
 * handlers, never inside a request transaction. `referenceId` is the outbox message id: once a
 * provider took it (or may have), a redelivery sends nothing. A temporary failure throws; a
 * permanent one, or no provider at all, ends here and is visible in the delivery attempts.
 */
@Injectable()
export class TransactionalEmail {
  constructor(
    private readonly prisma: PrismaService,
    private readonly router: MessageRouter,
  ) {}

  /** `marketId`, when the caller knows it, lets that market's templates apply. */
  async deliver(
    referenceId: string,
    to: string,
    template: EmailTemplate,
    marketId?: string,
  ): Promise<void> {
    const done = await this.prisma.messageDeliveryAttempt.count({
      where: { referenceId, outcome: { in: ['ACCEPTED', 'UNKNOWN'] } },
    });
    if (done > 0) return;
    const { retryable } = await this.router.dispatch({
      referenceId,
      channel: 'EMAIL',
      target: to,
      purpose: template.kind,
      template,
      marketId,
    });
    if (retryable) throw new EmailDeliveryRetry();
  }
}
