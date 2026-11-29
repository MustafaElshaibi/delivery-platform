import { Module } from '@nestjs/common';
import { AccountQueries } from './application/account-queries.js';

/**
 * Read-only account facts for other modules, without HTTP controllers or guards: lets the worker
 * process use them (the API gets the same provider from IdentityModule).
 */
@Module({
  providers: [AccountQueries],
  exports: [AccountQueries],
})
export class IdentityQueriesModule {}
