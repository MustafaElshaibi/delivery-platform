import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { parseEnv } from '../config/env.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { CourierService } from '../modules/delivery/application/courier.service.js';
import type { Principal } from '../modules/identity/application/principal.js';
import { normalizePhone } from '../modules/identity/domain/identifiers.js';
import { PrismaService } from '../platform/database/prisma.service.js';

/**
 * DEVELOPMENT ONLY. Makes an existing account an approved courier in the Aden development city,
 * so the courier app can be tried on a phone (T-MOBILE-005):
 *
 *   pnpm --filter @dp/api build && pnpm --filter @dp/api demo:courier -- --phone 771234567
 *
 * - The account must already exist with a verified phone (register in the customer app). The
 *   command never creates accounts and never reads or sets a password.
 * - Applies with a motorcycle and approves through `CourierService`, so the real rules apply:
 *   the COURIER role is granted and both steps are audited, the approval in the name of the first
 *   super administrator with a reason saying it was this command.
 * - Idempotent: an account that is already an approved courier is left alone. Refuses production;
 *   staging needs SEED_ALLOW_STAGING=true.
 */
async function main(): Promise<void> {
  loadLocalEnvFile();
  const env = parseEnv(process.env);
  const allowed =
    env.NODE_ENV === 'development' ||
    env.NODE_ENV === 'test' ||
    (env.NODE_ENV === 'staging' && process.env.SEED_ALLOW_STAGING === 'true');
  if (!allowed) {
    throw new Error(`Refused: NODE_ENV=${env.NODE_ENV}. Demo couriers are development data only.`);
  }

  const args = process.argv.slice(2);
  const at = args.indexOf('--phone');
  const raw = at >= 0 ? args[at + 1] : undefined;
  if (!raw) throw new Error('Usage: demo:courier -- --phone <phone of an existing account>');
  const phone = normalizePhone(raw, env.DEFAULT_PHONE_REGION);

  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const prisma = app.get(PrismaService);
    const couriers = app.get(CourierService);

    const user = await prisma.user.findUnique({ where: { phone } });
    if (!user) {
      throw new Error('No account with this phone: register it in the customer app first.');
    }
    const city = await prisma.city.findUnique({ where: { code: 'aden' } });
    if (!city || city.status !== 'ACTIVE') {
      throw new Error('The Aden city is missing or inactive: run `pnpm db:seed` first.');
    }
    const admin = await prisma.userRoleGrant.findFirst({
      where: { role: 'SUPER_ADMIN' },
      orderBy: { createdAt: 'asc' },
    });
    if (!admin) throw new Error('No super administrator: run `admin:bootstrap` first.');

    const profile = await prisma.courierProfile.findUnique({ where: { userId: user.id } });
    if (profile?.status === 'APPROVED') {
      process.stdout.write('[demo] This account is already an approved courier; nothing to do.\n');
      return;
    }

    const ctx = { requestId: null, userAgent: 'cli/seed-demo-courier' };
    if (!profile || profile.status === 'REJECTED') {
      await couriers.apply(user.id, { cityId: city.id, vehicleType: 'MOTORCYCLE' }, ctx);
    }

    const principal: Principal = {
      userId: admin.userId,
      sessionId: '00000000-0000-0000-0000-000000000000',
      clientType: 'ADMIN_WEB',
      roles: ['SUPER_ADMIN'],
      permissions: new Set(),
      mfa: 'SATISFIED',
      recentAuth: true,
      stepUpMethod: 'totp',
      mfaVerified: true,
    };
    await couriers.decide(user.id, 'approve', 'Development demo courier (demo:courier)', {
      principal,
      ctx,
    });

    process.stdout.write(
      '[demo] Approved as a courier in Aden (motorcycle). Sign in to the courier app with this ' +
        'account; sign in again in the customer app if it was open.\n',
    );
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`[demo] Failed: ${(error as Error).message}\n`);
  process.exitCode = 1;
});
