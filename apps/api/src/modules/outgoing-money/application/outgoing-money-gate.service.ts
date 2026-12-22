import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { type HoldCause, holdCauses } from '../domain/gate.js';
import { DatabaseIdentityReader } from './database-identity.reader.js';

/** Shared by every provider call being prepared, exclusive for whoever changes a hold. */
export const GATE_LOCK = 'outgoing-money-gate';

export interface GateReading {
  causes: HoldCause[];
  currentIdentity: string | null;
  confirmedIdentity: string | null;
}

/**
 * The only answer to "may money leave through a provider now?" (ADR-0043). Fails closed: whatever
 * cannot be read holds.
 */
@Injectable()
export class OutgoingMoneyGate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: DatabaseIdentityReader,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OutgoingMoneyGate.name);
  }

  /**
   * Call inside the transaction that prepares the provider call, after its row locks. Takes the
   * gate lock shared until that transaction ends, so a hold being placed (exclusive) waits for it,
   * and no call is prepared once the hold has committed.
   */
  async allows(tx: TransactionClient): Promise<boolean> {
    return (await this.readLocked(tx)).causes.length === 0;
  }

  /** The current state, read without blocking anybody. For screens and metrics. */
  async peek(): Promise<GateReading> {
    try {
      return await this.prisma.$transaction((tx) => this.read(tx));
    } catch (err) {
      return this.undeterminable(err);
    }
  }

  private async readLocked(tx: TransactionClient): Promise<GateReading> {
    // A failed statement aborts a PostgreSQL transaction: the savepoint keeps the caller's usable.
    try {
      await tx.$executeRawUnsafe('SAVEPOINT outgoing_money_gate');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${GATE_LOCK}))`;
      const reading = await this.read(tx);
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT outgoing_money_gate');
      return reading;
    } catch (err) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT outgoing_money_gate').catch(() => {});
      return this.undeterminable(err);
    }
  }

  /** Exclusive: returns once no preparation that started before is still open. */
  async lockExclusive(tx: TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${GATE_LOCK}))`;
  }

  /** Throws when the state cannot be read. */
  async read(tx: TransactionClient): Promise<GateReading> {
    const confirmed = await tx.confirmedDatabaseIdentity.findFirst({
      orderBy: { seq: 'desc' },
      select: { identity: true },
    });
    const manual = await tx.outgoingMoneyHold.count({
      where: { kind: 'MANUAL', releasedAt: null },
    });
    const currentIdentity = await this.identity.read(tx);
    const confirmedIdentity = confirmed?.identity ?? null;
    return {
      currentIdentity,
      confirmedIdentity,
      causes: holdCauses({
        currentIdentity,
        confirmedIdentity,
        manualHold: manual > 0,
        unconfirmedIsOpen: this.env.NODE_ENV === 'development' || this.env.NODE_ENV === 'test',
      }),
    };
  }

  private undeterminable(err: unknown): GateReading {
    this.logger.error({ err }, 'The outgoing money state could not be read: holding');
    return { causes: ['STATE_UNDETERMINABLE'], currentIdentity: null, confirmedIdentity: null };
  }
}
