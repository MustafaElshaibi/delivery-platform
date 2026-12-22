import { Injectable, type OnModuleInit } from '@nestjs/common';
import { OutgoingMoneyWaitingRegistry } from '../../outgoing-money/outgoing-money.public.js';

/** Provider payouts not yet sent: approved, or being sent with no call marked (ADR-0043). */
@Injectable()
export class PayoutOutgoingWaiting implements OnModuleInit {
  constructor(private readonly registry: OutgoingMoneyWaitingRegistry) {}

  onModuleInit(): void {
    this.registry.register('payouts', (tx) =>
      tx.settlementPayout.count({
        where: {
          method: 'PROVIDER',
          OR: [{ status: 'APPROVED' }, { status: 'PROCESSING', providerCallAt: null }],
        },
      }),
    );
  }
}
