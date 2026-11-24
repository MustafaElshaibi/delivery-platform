import { Module } from '@nestjs/common';
import { AddressService } from './application/address.service.js';
import { AddressQueries } from './customers.public.js';
import { AddressesController } from './presentation/addresses.controller.js';

/**
 * Customers (users' customer-side data). Owns: addresses.
 * Public contract: AddressQueries (snapshot for ordering) in customers.public.ts.
 */
@Module({
  controllers: [AddressesController],
  providers: [AddressService, AddressQueries],
  exports: [AddressQueries],
})
export class CustomersModule {}
