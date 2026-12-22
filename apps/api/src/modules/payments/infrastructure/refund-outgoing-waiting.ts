import { Injectable, type OnModuleInit } from '@nestjs/common';
import { OutgoingMoneyWaitingRegistry } from '../../outgoing-money/outgoing-money.public.js';

/** Provider refunds not yet sent (ADR-0043). */
@Injectable()
export class RefundOutgoingWaiting implements OnModuleInit {
  constructor(private readonly registry: OutgoingMoneyWaitingRegistry) {}

  onModuleInit(): void {
    this.registry.register('refunds', (tx) =>
      tx.refund.count({ where: { method: 'PROVIDER', status: 'REQUESTED' } }),
    );
  }
}
