/**
 * Public contract of the identity module (AGENTS.md §2: other modules use this file, never the
 * module's internals or tables).
 */
import type { SealedColumn } from '../../platform/key-rotation/sealed-column.js';
export type { Principal, RequestContext } from './application/principal.js';
export {
  MerchantOwnershipModule,
  type MerchantOwnershipPort,
  MerchantOwnershipRegistry,
} from './application/second-factor.js';
export { assertRecentAuth } from './application/principal.js';
export { normalizePhone, maskPhone } from './domain/identifiers.js';
export { PHONE_COUNTRIES } from './domain/phone-countries.js';
export { Permission, type PermissionValue } from './domain/permissions.js';
export { mayUseClient } from './domain/client-policy.js';
export {
  CurrentPrincipal,
  ReqContext,
  RequirePermissions,
  RequireRecentAuth,
} from './presentation/auth.guards.js';
export { MerchantAccountCommands } from './application/merchant-account.commands.js';
export { AccountQueries } from './application/account-queries.js';
export { CourierAccountCommands } from './application/courier-account.commands.js';
export { normalizeEmail } from './domain/identifiers.js';
export { RecipientMarkets } from './application/recipient-markets.js';
export { RecipientMarketsModule } from './recipient-markets.module.js';
export { PrincipalResolver } from './application/principal-resolver.js';
export {
  AccountDirectory,
  type AccountFilter,
  type AccountSummary,
} from './application/account-directory.js';

/** Encrypted values this module owns (key rotation). */
export const IDENTITY_SEALED_COLUMNS: readonly SealedColumn[] = [
  { table: 'users', column: 'mfa_secret_enc', purpose: 'mfa' },
];
export { AllSessionsRevocation } from './application/all-sessions-revocation.js';
