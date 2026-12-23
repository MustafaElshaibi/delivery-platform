import { Module } from '@nestjs/common';
import { RecipientMarkets } from './application/recipient-markets.js';

/** One registry per process, shared by identity's senders and the modules that answer it. */
@Module({ providers: [RecipientMarkets], exports: [RecipientMarkets] })
export class RecipientMarketsModule {}
