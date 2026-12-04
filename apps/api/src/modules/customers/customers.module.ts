import { Module } from '@nestjs/common';
import { GeoModule } from '../geo/geo.module.js';
import { AddressService } from './application/address.service.js';
import { AddressQueries } from './customers.public.js';
import { AddressRulesController } from './presentation/address-rules.controller.js';
import { AddressesController } from './presentation/addresses.controller.js';

/**
 * Customers (users' customer-side data). Owns: addresses.
 * Public contract: AddressQueries (snapshot for ordering) in customers.public.ts.
 */
@Module({
  imports: [GeoModule],
  controllers: [AddressesController, AddressRulesController],
  providers: [AddressService, AddressQueries],
  exports: [AddressQueries],
})
export class CustomersModule {}
