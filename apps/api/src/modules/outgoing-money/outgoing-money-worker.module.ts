import { Module } from '@nestjs/common';
import { OutgoingMoneyMonitor } from './infrastructure/outgoing-money-monitor.js';
import { OutgoingMoneyModule } from './outgoing-money.module.js';

@Module({ imports: [OutgoingMoneyModule], providers: [OutgoingMoneyMonitor] })
export class OutgoingMoneyWorkerModule {}
