import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createIntegrationModule } from '../helpers/integration-module.js';
import { randomPhone, unusedPhone } from '../helpers/phones.js';

/** The helper that keeps registrations in a reused database from colliding (409). */
describe('unusedPhone', () => {
  it('skips a number an account already holds', async () => {
    const moduleRef = await createIntegrationModule();
    const prisma = moduleRef.get(PrismaService);
    const taken = await unusedPhone(prisma);
    const free = await unusedPhone(prisma);
    const user = await prisma.user.create({
      data: { phone: taken, passwordHash: 'not-a-hash', displayName: 'Phone holder' },
    });
    try {
      const candidates = [taken, free];
      await expect(unusedPhone(prisma, () => candidates.shift() ?? randomPhone())).resolves.toBe(
        free,
      );
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
      await moduleRef.close();
    }
  });
});
