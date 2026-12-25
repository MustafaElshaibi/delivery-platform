import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { AppModule } from '../../src/app.module.js';
import { parseEnv } from '../../src/config/env.js';
import { configureApp } from '../../src/platform/http/configure-app.js';
import { LOG_DESTINATION } from '../../src/platform/logging/logging.module.js';
import { type Auth, marketplace, PASSWORD } from '../helpers/marketplace.js';

/**
 * T-SEC-004, ASVS 16.2.1 and 16.3: what the API really writes for a request, read from the
 * logger's own destination. The events are listed in docs/logging.md.
 */
describe('Security logging (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  const lines: Record<string, unknown>[] = [];
  const written = () => lines.splice(0, lines.length);
  const http = () => world.http();
  const level = process.env['LOG_LEVEL'];

  beforeAll(async () => {
    process.env['LOG_LEVEL'] = 'info';
    const destination = new Writable({
      write(chunk: Buffer, _encoding, done) {
        for (const line of chunk.toString().split('\n').filter(Boolean)) {
          lines.push(JSON.parse(line) as Record<string, unknown>);
        }
        done();
      },
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LOG_DESTINATION)
      .useValue(destination)
      .compile();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    configureApp(app, parseEnv(process.env));
    await app.init();
    world = marketplace(app);
  });

  afterAll(async () => {
    process.env['LOG_LEVEL'] = level;
    await app.close();
  });

  const closing = () => lines.find((l) => 'res' in l);

  it('says who made the request on its closing line, and nothing personal', async () => {
    const customer: { userId: string; auth: Auth } = await world.customer();
    written();
    await http().get('/api/v1/me').set(customer.auth).expect(200);
    await new Promise((resolve) => setImmediate(resolve));
    expect(closing()).toMatchObject({
      userId: customer.userId,
      sessionId: expect.any(String),
      service: 'api',
      time: expect.any(Number),
    });
  });

  it('records refused input, a missing resource and a refused state, without the content', async () => {
    const customer = await world.customer();
    written();
    const canary = `canary-${randomUUID()}`;
    await http()
      .post('/api/v1/cart/items')
      .set(customer.auth)
      .send({ [canary]: canary, quantity: canary })
      .expect(400);
    await http().get(`/api/v1/orders/${randomUUID()}`).set(customer.auth).expect(404);
    await http().get('/api/v1/admin/audit-logs').set(customer.auth).expect(403);

    const events = lines.filter((l) => 'securityEvent' in l);
    expect(events.map((l) => [l['securityEvent'], l['status'], l['userId']])).toEqual([
      ['input_refused', 400, customer.userId],
      ['resource_not_found', 404, customer.userId],
      ['access_refused', 403, customer.userId],
    ]);
    // Not even the field names the client made up.
    expect(JSON.stringify(events.map((e) => ({ ...e, req: undefined })))).not.toContain(canary);
  });

  it('records a sign-in refresh with its factor, and no token', async () => {
    const customer = await world.customer();
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: customer.phone, password: PASSWORD, clientType: 'CUSTOMER_APP' })
      .expect(200);
    const { refreshToken } = login.body.data as { refreshToken: string };
    written();
    const refreshed = await http().post('/api/v1/auth/refresh').send({ refreshToken }).expect(200);
    expect(lines.find((l) => l['securityEvent'] === 'authentication')).toMatchObject({
      factor: 'refresh_token',
      userId: customer.userId,
      clientType: 'CUSTOMER_APP',
    });
    const all = JSON.stringify(lines);
    expect(all).not.toContain(refreshToken);
    expect(all).not.toContain((refreshed.body.data as { refreshToken: string }).refreshToken);
  });
});
