import { randomInt } from 'node:crypto';
import type { PrismaService } from '../../src/platform/database/prisma.service.js';

/** A random Yemeni mobile number. Prefer {@link unusedPhone} for registering an account. */
export const randomPhone = () => `+96777${String(randomInt(0, 10_000_000)).padStart(7, '0')}`;

/**
 * A number no account of this database holds. Test databases are reused, and accounts with
 * history (orders, deliveries) are kept, so a random number can already be taken: registration
 * then answers 409 IDENTIFIER_UNAVAILABLE and an unrelated test fails.
 */
export async function unusedPhone(
  prisma: PrismaService,
  candidate: () => string = randomPhone,
): Promise<string> {
  for (;;) {
    const phone = candidate();
    if ((await prisma.user.count({ where: { phone } })) === 0) return phone;
  }
}
