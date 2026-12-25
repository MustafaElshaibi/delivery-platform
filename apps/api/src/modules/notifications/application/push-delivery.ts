import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { builtInPushText, normalizeLocale, type PushOutcome, pushData } from '../domain/push.js';
import { KEY_OF_NOTIFICATION_TYPE } from '../domain/template-registry.js';
import { PushProvider } from './push-provider.js';
import { TemplateResolver } from './template-resolver.js';
import { OrderParties } from '../../ordering/ordering.public.js';

/** Thrown when some device needs another attempt; BullMQ retries the job with backoff. */
export class PushRetryError extends Error {
  constructor(readonly pending: number) {
    super(`${pending} push delivery(ies) will be retried`);
    this.name = 'PushRetryError';
  }
}

export interface PushRunResult {
  sent: number;
  skipped: number;
  failed: number;
  revoked: number;
}

/**
 * Pushes one recorded notification to the account's devices (T-NOTIFY-003, ADR-0039). Runs in
 * the worker after the notification row and its outbox event committed, so nothing here can
 * touch an order: a push problem ends as a `push_deliveries` row (or a retry), never as an
 * error in the business transaction.
 *
 * Idempotent per (notification, device): a final outcome is stored once; a redelivered job
 * skips devices that already have one. A transient error leaves no row and is retried.
 */
@Injectable()
export class PushDelivery {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: PushProvider,
    private readonly templates: TemplateResolver,
    private readonly logger: PinoLogger,
    private readonly orderRefs: OrderParties,
  ) {
    this.logger.setContext(PushDelivery.name);
  }

  /** @param finalAttempt when true a transient error is recorded as FAILED instead of retried. */
  async deliver(notificationId: string, finalAttempt = false): Promise<PushRunResult> {
    const result: PushRunResult = { sent: 0, skipped: 0, failed: 0, revoked: 0 };
    const notification = await this.prisma.notification.findUnique({
      where: { id: notificationId },
    });
    // Erased content (D-023) is never pushed.
    if (!notification || notification.erasedAt) return result;

    const tokens = await this.prisma.deviceToken.findMany({
      where: {
        userId: notification.userId,
        app: notification.app,
        revokedAt: null,
        deliveries: { none: { notificationId } },
      },
    });
    if (tokens.length === 0) return result;

    if (!this.provider.isConfigured()) {
      const { count } = await this.prisma.pushDelivery.createMany({
        data: tokens.map((t) => ({
          notificationId,
          deviceTokenId: t.id,
          status: 'SKIPPED' as const,
          errorCode: 'NOT_CONFIGURED',
        })),
        skipDuplicates: true,
      });
      result.skipped = count;
      return result;
    }

    const data = (notification.data ?? {}) as Record<string, unknown>;
    let pending = 0;
    for (const token of tokens) {
      const locale = normalizeLocale(token.locale);
      const text = await this.text(notification.type, locale, data);
      let outcome: PushOutcome;
      try {
        outcome = await this.provider.send({
          token: token.token,
          title: text.title,
          body: text.body,
          data: pushData(notification.id, notification.type, data),
          idempotencyKey: `${notification.id}:${token.id}`,
        });
      } catch {
        outcome = { status: 'TRANSIENT', code: 'ADAPTER_ERROR' };
      }

      if (outcome.status === 'TRANSIENT' && !finalAttempt) {
        pending += 1;
        continue;
      }
      const status =
        outcome.status === 'SENT'
          ? 'SENT'
          : outcome.status === 'INVALID_TOKEN'
            ? 'TOKEN_REVOKED'
            : 'FAILED';
      if (outcome.status === 'INVALID_TOKEN') {
        await this.prisma.deviceToken.updateMany({
          where: { id: token.id, revokedAt: null },
          data: { revokedAt: new Date(), revokedReason: 'PROVIDER_INVALID' },
        });
      }
      await this.prisma.pushDelivery.createMany({
        data: [
          {
            notificationId,
            deviceTokenId: token.id,
            status,
            errorCode: outcome.status === 'SENT' ? null : outcome.code,
            providerMessageId: outcome.status === 'SENT' ? outcome.providerMessageId : null,
          },
        ],
        skipDuplicates: true,
      });
      if (status === 'SENT') result.sent += 1;
      else if (status === 'TOKEN_REVOKED') result.revoked += 1;
      else {
        result.failed += 1;
        // Codes only: never the token or the text.
        this.logger.warn(
          {
            notificationId,
            deviceTokenId: token.id,
            code: outcome.status === 'SENT' ? null : outcome.code,
          },
          'Push delivery failed',
        );
      }
    }
    if (pending > 0) throw new PushRetryError(pending);
    return result;
  }

  /** Published PUSH template when there is one; otherwise the built-in wording. */
  private async text(
    type: string,
    locale: 'ar' | 'en',
    data: Record<string, unknown>,
  ): Promise<{ title: string; body: string }> {
    const key = KEY_OF_NOTIFICATION_TYPE.get(type);
    if (key) {
      const short = (v: unknown) =>
        typeof v === 'string' ? v.slice(0, 8).toUpperCase() : undefined;
      const orderId = typeof data['orderId'] === 'string' ? data['orderId'] : null;
      const orderRef = orderId ? (await this.orderRefs.numbers([orderId])).get(orderId) : undefined;
      const rendered = await this.templates.render({
        key,
        channel: 'PUSH',
        requestedLocale: locale,
        values: {
          orderRef,
          deliveryRef: short(data['deliveryId']),
          ticketRef: typeof data['ticketNumber'] === 'string' ? data['ticketNumber'] : undefined,
          reasonCode: typeof data['reasonCode'] === 'string' ? data['reasonCode'] : undefined,
        },
      });
      if (rendered?.title) return { title: rendered.title, body: rendered.body };
    }
    return builtInPushText(type, locale);
  }
}
