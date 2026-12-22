import { Module } from '@nestjs/common';
import { OutgoingMoneyModule } from './outgoing-money.module.js';
import { AdminOutgoingMoneyController } from './presentation/admin-outgoing-money.controller.js';

@Module({ imports: [OutgoingMoneyModule], controllers: [AdminOutgoingMoneyController] })
export class OutgoingMoneyApiModule {}
