import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { RecipientMarkets, RecipientMarketsModule } from '../identity/identity.public.js';
import { AddressQueries } from './customers.public.js';

/** Tells identity's message senders the market of a customer's default address. */
@Injectable()
class CustomerRecipientMarkets implements OnModuleInit {
  constructor(
    private readonly markets: RecipientMarkets,
    private readonly addresses: AddressQueries,
  ) {}

  onModuleInit(): void {
    this.markets.register((userId) => this.addresses.defaultMarketOf(userId));
  }
}

@Module({
  imports: [RecipientMarketsModule],
  providers: [AddressQueries, CustomerRecipientMarkets],
})
export class CustomersWorkerModule {}
