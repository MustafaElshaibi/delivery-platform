import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule } from '../config/config.module.js';
import { ConfigValidationError, parseEnv } from '../config/env.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { POLICIES } from '../modules/configuration/domain/policy-registry.js';
import { maskEmail, normalizeEmail } from '../modules/identity/domain/identifiers.js';
import { assertAcceptablePassword } from '../modules/identity/domain/password-policy.js';
import { PasswordHasher } from '../modules/identity/infrastructure/password-hasher.js';
import { AuditLogService } from '../platform/audit/audit-log.service.js';
import { PrismaService } from '../platform/database/prisma.service.js';
import { LoggingModule } from '../platform/logging/logging.module.js';
import { PlatformModule } from '../platform/platform.module.js';

@Module({
  imports: [ConfigModule, LoggingModule.forService('worker'), PlatformModule],
  providers: [PasswordHasher],
})
class BootstrapModule {}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

/**
 * Creates the FIRST platform super administrator (D-002/D-017: no hard-coded credentials).
 *
 *   BOOTSTRAP_ADMIN_PASSWORD='<long passphrase>' \
 *     pnpm --filter @dp/api admin:bootstrap -- --email ops@example.com --name "Platform Owner"
 *
 * - The password comes from the environment (never a CLI argument → not in shell history/ps).
 * - Refuses to run when any super administrator already exists; further staff are created
 *   through the audited admin API (POST /admin/staff).
 * - MFA enrollment is enforced at first sign-in (ADMIN_MFA_REQUIRED).
 */
async function main(): Promise<void> {
  loadLocalEnvFile();
  parseEnv(process.env);
  const emailArg = argument('email');
  const name = argument('name') ?? 'Platform administrator';
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!emailArg || !password) {
    throw new Error(
      'Usage: BOOTSTRAP_ADMIN_PASSWORD=... admin:bootstrap -- --email <email> [--name <name>]',
    );
  }
  const email = normalizeEmail(emailArg);
  // No branding exists before the first administrator: the registry's default names apply.
  const brand = POLICIES['platform.branding'].defaultValue;
  const personName = argument('name');
  assertAcceptablePassword(password, [email], {
    ...(personName ? { personName } : {}),
    platformNames: brand ? [brand.nameAr, brand.nameEn] : [],
  });

  const app = await NestFactory.createApplicationContext(BootstrapModule, { logger: false });
  try {
    const prisma = app.get(PrismaService);
    const passwordHash = await app.get(PasswordHasher).hash(password);
    const userId = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('identity:super-admins'))::text`;
      const existing = await tx.userRoleGrant.count({ where: { role: 'SUPER_ADMIN' } });
      if (existing > 0) {
        throw new Error('A super administrator already exists; use the admin API to add staff.');
      }
      const user = await tx.user.create({
        data: {
          email,
          displayName: name,
          passwordHash,
          roles: { create: [{ role: 'SUPER_ADMIN' }] },
        },
        select: { id: true },
      });
      await app.get(AuditLogService).record(
        {
          actorType: 'SYSTEM',
          action: 'admin.bootstrapped',
          resourceType: 'user',
          resourceId: user.id,
          metadata: { email: maskEmail(email) },
        },
        tx,
      );
      return user.id;
    });
    process.stdout.write(
      `Super administrator created (id ${userId}). Sign in on the admin console; ` +
        'MFA enrollment is required at first sign-in.\n',
    );
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigValidationError ? error.message : (error as Error).message);
  process.exit(1);
});
