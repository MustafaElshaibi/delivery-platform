import type { INestApplication } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { marketplace } from '../helpers/marketplace.js';

/** T-GEO-009: a phone number of any country works, with the country the user selected. */
describe('International phones (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  const http = () => world.http();
  const password = 'a long enough passphrase';

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
  });

  afterAll(async () => {
    await app.close();
  });

  const register = (body: object) =>
    http()
      .post('/api/v1/auth/register')
      .send({ password, displayName: 'Visitor', ...body });

  it('registers, signs in and resets a Saudi number typed nationally', async () => {
    const national = `050${randomInt(0, 10_000_000).toString().padStart(7, '0')}`;
    const e164 = `+966${national.slice(1)}`;
    const created = await register({ phone: national, phoneCountry: 'SA' }).expect(201);
    const userId = created.body.data.userId as string;
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).phone).toBe(e164);

    for (const identifier of [{ identifier: national, phoneCountry: 'SA' }, { identifier: e164 }]) {
      await http()
        .post('/api/v1/auth/login')
        .send({ ...identifier, password, clientType: 'CUSTOMER_APP' })
        .expect(200);
    }
    const duplicate = await register({ phone: e164 });
    expect([duplicate.status, duplicate.body.error.code]).toEqual([409, 'IDENTIFIER_UNAVAILABLE']);

    const before = await prisma.verificationChallenge.count({ where: { userId } });
    await http()
      .post('/api/v1/auth/password-reset/request')
      .send({ identifier: national, phoneCountry: 'SA' })
      .expect(202);
    expect(await prisma.verificationChallenge.count({ where: { userId } })).toBe(before + 1);
  });

  it('refuses an unknown country and lists the choices without a session', async () => {
    const bad = await register({ phone: '771234567', phoneCountry: 'ZZ' });
    expect([bad.status, bad.body.error.code]).toEqual([400, 'INVALID_PHONE']);
    const list = await http().get('/api/v1/phone-countries').expect(200);
    expect(list.body.data).toContainEqual(expect.objectContaining({ code: 'SA', dialCode: '966' }));
  });
});
