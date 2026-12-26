import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { CourierAssignmentQueries } from '../../delivery/delivery.public.js';
import {
  normalizeLocale,
  type OfferPush,
  offerCollapseKey,
  offerPushData,
  offerPushText,
  type PushOutcome,
} from '../domain/push.js';
import { PushRetryError, type PushRunResult } from './push-delivery.js';
import { PushProvider } from './push-provider.js';

/** The job's data: the offer, and the devices that already have a final outcome. */
export interface OfferPushJob extends OfferPush {
  done?: string[];
}

/**
 * Tells a courier's devices about a new delivery offer (T-MOBILE-013, ADR-0051). Runs in the
 * worker after the offer committed, so nothing here can touch dispatch.
 *
 * An offer closes within about a minute, so nothing is stored: every attempt asks delivery
 * whether the offer is still open and sends with the time it has left. Devices with a final
 * outcome are remembered in the job itself, so a retry does not repeat them; a crash between a
 * send and that write can send twice, which the collapse key and the app fold into one.
 */
@Injectable()
export class OfferPushDelivery {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: PushProvider,
    private readonly offers: CourierAssignmentQueries,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OfferPushDelivery.name);
  }

  async deliver(
    job: OfferPushJob,
    finalAttempt: boolean,
    remember: (done: string[]) => Promise<void>,
  ): Promise<PushRunResult> {
    const result: PushRunResult = { sent: 0, skipped: 0, failed: 0, revoked: 0 };
    if (!this.provider.isConfigured()) return result;

    const done = [...(job.done ?? [])];
    const tokens = await this.prisma.deviceToken.findMany({
      where: { userId: job.courierId, app: 'COURIER_APP', revokedAt: null, id: { notIn: done } },
    });

    let pending = 0;
    for (const token of tokens) {
      // Asked again for every device: a slow provider must not outlive the offer.
      const secondsLeft = await this.offers.openOfferSecondsLeft(job.offerId, job.courierId);
      if (secondsLeft === null) return result;

      let outcome: PushOutcome;
      try {
        outcome = await this.provider.send({
          token: token.token,
          ...offerPushText(normalizeLocale(token.locale)),
          data: offerPushData(job),
          idempotencyKey: `${job.offerId}:${token.id}`,
          ttlSeconds: secondsLeft,
          collapseKey: offerCollapseKey(job.offerId),
          androidDataOnly: true,
        });
      } catch {
        outcome = { status: 'TRANSIENT', code: 'ADAPTER_ERROR' };
      }

      if (outcome.status === 'TRANSIENT' && !finalAttempt) {
        pending += 1;
        continue;
      }
      if (outcome.status === 'SENT') {
        result.sent += 1;
      } else if (outcome.status === 'INVALID_TOKEN') {
        await this.prisma.deviceToken.updateMany({
          where: { id: token.id, revokedAt: null },
          data: { revokedAt: new Date(), revokedReason: 'PROVIDER_INVALID' },
        });
        result.revoked += 1;
      } else {
        result.failed += 1;
        // Codes and ids only: never the token.
        this.logger.warn(
          { offerId: job.offerId, deviceTokenId: token.id, code: outcome.code },
          'Offer push failed',
        );
      }
      done.push(token.id);
      await remember([...done]);
    }
    if (pending > 0) throw new PushRetryError(pending);
    return result;
  }
}
