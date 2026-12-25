import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { StoreDebts } from './application/store-debts.js';

/** The store debt limit (D-074), shared by checkout, dispatch and the account views. Owns no table. */
@Module({
  imports: [ConfigurationCoreModule, GeoModule, LedgerModule],
  providers: [StoreDebts],
  exports: [StoreDebts],
})
export class StoreDebtCoreModule {}
