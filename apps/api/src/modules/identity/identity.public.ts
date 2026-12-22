/**
 * Public contract of the identity module (AGENTS.md §2: other modules use this file, never the
 * module's internals or tables).
 */
export type { Principal, RequestContext } from './application/principal.js';
export { assertRecentAuth } from './application/principal.js';
export { normalizePhone, maskPhone } from './domain/identifiers.js';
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
export { PrincipalResolver } from './application/principal-resolver.js';
export {
  AccountDirectory,
  type AccountFilter,
  type AccountSummary,
} from './application/account-directory.js';
