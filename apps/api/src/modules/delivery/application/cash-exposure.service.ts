import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { PaymentsService } from '../../payments/payments.public.js';
import { ACTIVE_STATUSES } from '../domain/delivery-state.js';

/** A courier's cash exposure in one market (D-012), every part counted once. */
export interface CashExposure {
  /** Cash in hand: collected − handed in − declared short. */
  heldMinor: bigint;
  /** Shortages declared at a close and not resolved yet: still custody, never freed. */
  openShortageMinor: bigint;
  /** Expected cash of deliveries in progress. */
  activeExpectedMinor: bigint;
  /** held + open shortages + in progress: what the limit is compared with (plus a new delivery). */
  exposureMinor: bigint;
}

/**
 * The one calculation of a courier's cash exposure (D-012, T-WEB-015). Assignment (dispatch) and
 * the Finance breakdown both call it, so what Finance sees is exactly what accepts or refuses a
 * cash delivery. Reads in the caller's transaction when given one.
 */
@Injectable()
export class CashExposureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
  ) {}

  async of(
    courierId: string,
    marketId: string,
    db: TransactionClient = this.prisma,
  ): Promise<CashExposure> {
    const cash = await this.payments.cashSummary(db, courierId, marketId);
    const active = await db.delivery.aggregate({
      // Store-leg cash is the merchant's, never platform custody (D-012).
      where: { courierId, leg: 'PLATFORM', status: { in: [...ACTIVE_STATUSES] } },
      _sum: { expectedCashMinor: true },
    });
    const activeExpectedMinor = active._sum.expectedCashMinor ?? 0n;
    return {
      heldMinor: cash.heldMinor,
      openShortageMinor: cash.openShortageMinor,
      activeExpectedMinor,
      exposureMinor: cash.heldMinor + cash.openShortageMinor + activeExpectedMinor,
    };
  }
}
