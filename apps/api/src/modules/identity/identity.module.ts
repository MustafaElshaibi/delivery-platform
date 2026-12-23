import { Module, type Provider } from '@nestjs/common';
import { AccountDirectory } from './application/account-directory.js';
import { AccountQueries } from './application/account-queries.js';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { PasswordAttempts } from './application/password-attempts.service.js';
import { PasswordRules } from './application/password-rules.service.js';
import { AccountService } from './application/account.service.js';
import { AdminUsersService } from './application/admin-users.service.js';
import { AuthService } from './application/auth.service.js';
import { CourierAccountCommands } from './application/courier-account.commands.js';
import { MerchantAccountCommands } from './application/merchant-account.commands.js';
import { MfaService } from './application/mfa.service.js';
import { MerchantOwnershipModule, SecondFactorPolicy } from './application/second-factor.js';
import { SecurityNotices } from './application/security-notices.js';
import { SessionService } from './application/session.service.js';
import { VerificationService } from './application/verification.service.js';
import { AccessTokenService } from './infrastructure/access-token.service.js';
import { PasswordHasher } from './infrastructure/password-hasher.js';
import { AdminUsersController } from './presentation/admin-users.controller.js';
import { AuthController } from './presentation/auth.controller.js';
import { PrincipalResolver } from './application/principal-resolver.js';
import { AuthGuard, PermissionsGuard } from './presentation/auth.guards.js';
import { MeController } from './presentation/me.controller.js';
import { PhoneCountriesController } from './presentation/phone-countries.controller.js';

const CORE_PROVIDERS: Provider[] = [
  PasswordHasher,
  PasswordAttempts,
  PasswordRules,
  AccessTokenService,
  SessionService,
  VerificationService,
  AuthService,
  SecondFactorPolicy,
  SecurityNotices,
  AccountService,
  MfaService,
  AdminUsersService,
  MerchantAccountCommands,
  AccountQueries,
  AccountDirectory,
  CourierAccountCommands,
  PrincipalResolver,
];

/**
 * Identity & access (D-002, D-017, ADR-0006). Owns: users, user_roles, user_sessions,
 * refresh_tokens, verification_challenges, mfa_recovery_codes.
 * Public contract for other modules: AuthGuard/PermissionsGuard, the Principal type, decorators.
 */
@Module({
  imports: [ConfigurationCoreModule, MerchantOwnershipModule],
  controllers: [AuthController, MeController, AdminUsersController, PhoneCountriesController],
  providers: [...CORE_PROVIDERS, AuthGuard, PermissionsGuard],
  exports: [
    AuthGuard,
    PermissionsGuard,
    AccessTokenService,
    SessionService,
    MerchantAccountCommands,
    AccountQueries,
    AccountDirectory,
    CourierAccountCommands,
    PrincipalResolver,
  ],
})
export class IdentityModule {}
