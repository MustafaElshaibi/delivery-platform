import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { HOLDERS, type Persona, PERSONAS, PUBLIC_ROUTES, ROUTES } from '../helpers/authz-matrix.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace, PASSWORD } from '../helpers/marketplace.js';
import { liveRoutes } from '../helpers/route-inventory.js';

/**
 * T-SEC-001, layer 1: every authenticated route, with no resource fixtures. Guards run before
 * validation, so a made-up id and an empty body are enough to prove who gets past them.
 * Ownership of real resources is in authorization-ownership.int-spec.ts.
 */
describe('Authorization: every route (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let actors: Record<Persona, Auth>;
  let ops: Auth;
  let cityId: string;
  let geo: { marketId: string; cityId: string };
  const http = () => world.http();

  const matrix = Object.entries(ROUTES).flatMap(([permission, routes]) =>
    routes.map((route) => ({ route, permission })),
  );
  const guarded = matrix.filter((r) => r.permission !== '-');

  const PARAMS: Record<string, string> = {
    code: 'ZZ',
    key: 'dispatch.timing',
    scope: 'PLATFORM',
    revision: '1',
    role: 'COURIER',
  };

  /** Calls a matrix route with ids that match nothing and an empty body. */
  async function call(route: string, auth?: Auth) {
    const [method, template] = route.split(' ') as [string, string];
    const path = template.replace(/:(\w+)/g, (_, name: string) => PARAMS[name] ?? randomUUID());
    const request = http()
      [method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'](`/api/v1${path}`)
      .set('Idempotency-Key', `k-${randomUUID()}`);
    if (auth) request.set(auth);
    const res = method === 'GET' ? await request : await request.send({});
    return { status: res.status, code: res.body?.error?.code as string | undefined };
  }

  const signIn = async (identifier: string, clientType: string) => {
    const res = await http()
      .post('/api/v1/auth/login')
      .send({ identifier, password: PASSWORD, clientType })
      .expect(200);
    return { Authorization: `Bearer ${res.body.data.accessToken as string}` };
  };

  beforeAll(async () => {
    app = await createTestApp();
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    cityId = geo.cityId;
    const shop = await world.merchantWithStore(ops, geo);
    actors = {
      CUSTOMER: (await world.customer()).auth,
      COURIER: (await world.courier(ops, cityId)).auth,
      MERCHANT: shop.owner,
      SUPPORT: await world.staff('SUPPORT'),
      FINANCE: await world.staff('FINANCE'),
      OPS_ADMIN: await world.staff('OPS_ADMIN'),
      SUPER_ADMIN: await world.superAdmin(),
    };
  }, 120_000);

  afterAll(async () => {
    await app.close();
  });

  it('the matrix lists every authenticated route with the permission the guard enforces', () => {
    const live = liveRoutes(app)
      .filter((r) => !r.isPublic)
      .map((r) => `${r.route} ${r.permission}`);
    const expected = matrix.map((r) => `${r.route} ${r.permission}`);
    expect(live.sort()).toEqual(expected.sort());
  });

  it('the public routes are exactly the listed ones (a new @Public() route must be added on purpose)', () => {
    const live = liveRoutes(app)
      .filter((r) => r.isPublic)
      .map((r) => r.route);
    expect(live.sort()).toEqual([...PUBLIC_ROUTES].sort());
  });

  it('every authenticated route refuses a request without a session', async () => {
    const wrong: string[] = [];
    for (const { route } of matrix) {
      const res = await call(route);
      if (res.status !== 401) wrong.push(`${route} → ${res.status}`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it.each(PERSONAS)(
    '%s is refused exactly where the permission is missing',
    async (persona) => {
      const wrong: string[] = [];
      for (const { route, permission } of guarded) {
        const allowed = HOLDERS[permission]!.includes(persona);
        const res = await call(route, actors[persona]);
        const forbidden = res.status === 403 && res.code === 'FORBIDDEN';
        if (allowed ? forbidden || res.status === 401 || res.status >= 500 : !forbidden) {
          wrong.push(`${route} (${permission}) → ${res.status} ${res.code ?? ''}`);
        }
      }
      expect(wrong).toEqual([]);
    },
    120_000,
  );

  describe('suspension applies to the next request of an existing session', () => {
    const everyRouteIs401 = async (auth: Auth) => {
      const wrong: string[] = [];
      for (const { route } of matrix) {
        const res = await call(route, auth);
        if (res.status !== 401) wrong.push(`${route} → ${res.status}`);
      }
      expect(wrong).toEqual([]);
    };

    const accounts: [string, () => Promise<{ userId: string; auth: Auth; login: object }>][] = [
      [
        'customer',
        async () => {
          const c = await world.customer();
          return { ...c, login: { identifier: c.phone, clientType: 'CUSTOMER_APP' } };
        },
      ],
      [
        'courier',
        async () => {
          const c = await world.courier(ops, cityId);
          return { ...c, login: { identifier: c.phone, clientType: 'COURIER_APP' } };
        },
      ],
      [
        'merchant owner',
        async () => {
          const shop = await world.merchantWithStore(ops, geo);
          const member = await world.prisma.merchantMember.findFirstOrThrow({
            where: { merchantId: shop.merchantId },
            select: { userId: true, user: { select: { email: true } } },
          });
          return {
            userId: member.userId,
            auth: shop.owner,
            login: { identifier: member.user.email, clientType: 'MERCHANT_WEB' },
          };
        },
      ],
      [
        'staff member',
        async () => {
          const auth = await world.staff('FINANCE');
          const me = await http().get('/api/v1/me').set(auth).expect(200);
          return {
            userId: me.body.data.id as string,
            auth,
            login: { identifier: me.body.data.email as string, clientType: 'ADMIN_WEB' },
          };
        },
      ],
    ];

    it.each(accounts)(
      'a suspended %s: 401 everywhere, and cannot sign in again',
      async (_, make) => {
        const account = await make();
        await http().get('/api/v1/me').set(account.auth).expect(200);
        await http()
          .post(`/api/v1/admin/users/${account.userId}/suspend`)
          .set(actors.SUPER_ADMIN)
          .send({ reason: 'authorization test' })
          .expect(200);
        await everyRouteIs401(account.auth);
        const login = await http()
          .post('/api/v1/auth/login')
          .send({ ...account.login, password: PASSWORD })
          .expect(403);
        expect(login.body.error.code).toBe('ACCOUNT_SUSPENDED');
      },
      120_000,
    );
  });

  describe('permissions the service decides', () => {
    let customerId: string;
    let staffId: string;

    beforeAll(async () => {
      customerId = (await world.customer()).userId;
      const support = await world.staff('SUPPORT');
      staffId = (await http().get('/api/v1/me').set(support).expect(200)).body.data.id;
    });

    // [actor, what, request, expected status]
    const rows: [Persona, string, () => [string, string, object?], number][] = [
      [
        'SUPPORT',
        'grant an account role',
        () => ['post', `/admin/users/${customerId}/roles`, { role: 'COURIER' }],
        403,
      ],
      [
        'FINANCE',
        'revoke an account role',
        () => ['delete', `/admin/users/${customerId}/roles/CUSTOMER`],
        403,
      ],
      [
        'CUSTOMER',
        'grant itself a platform role',
        () => ['post', `/admin/users/${customerId}/roles`, { role: 'SUPER_ADMIN' }],
        403,
      ],
      [
        'OPS_ADMIN',
        'grant a platform role',
        () => ['post', `/admin/users/${customerId}/roles`, { role: 'SUPPORT' }],
        403,
      ],
      [
        'OPS_ADMIN',
        'suspend a staff account',
        () => ['post', `/admin/users/${staffId}/suspend`, { reason: 'not allowed' }],
        403,
      ],
      [
        'OPS_ADMIN',
        'activate a staff account',
        () => ['post', `/admin/users/${staffId}/activate`],
        403,
      ],
    ];

    it.each(rows)('%s may not %s', async (persona, _, request, status) => {
      const [method, path, body] = request();
      const res = await http()
        [method as 'post' | 'delete'](`/api/v1${path}`)
        .set(actors[persona])
        .send(body);
      expect([res.status, res.body.error?.code]).toEqual([status, 'FORBIDDEN']);
    });

    // [policy, who may change it]; the guard only asks for policies.read.
    const policies: [string, Persona][] = [
      ['dispatch.timing', 'OPS_ADMIN'],
      ['courier.cash_limit', 'FINANCE'],
    ];

    it.each(policies)(
      'only the owning staff group changes %s, though all staff read it',
      async (key, owner) => {
        const path = `/api/v1/admin/policies/${key}/scopes/MARKET?subjectId=${geo.marketId}`;
        const before = await http().get(path).set(actors.SUPPORT).expect(200);
        for (const persona of ['SUPPORT', 'FINANCE', 'OPS_ADMIN'] as const) {
          if (persona === owner) continue;
          const refused = await http().put(path).set(actors[persona]).send({
            value: null,
            reason: 'authorization test',
            expectedRevision: before.body.data.revision,
          });
          expect([persona, refused.status]).toEqual([persona, 403]);
        }
        const after = await http().get(path).set(actors.SUPPORT).expect(200);
        expect(after.body.data.revision).toBe(before.body.data.revision);
      },
    );

    it('a revoked staff role loses its permissions on the next request', async () => {
      const auth = await world.staff('SUPPORT');
      const id = (await http().get('/api/v1/me').set(auth).expect(200)).body.data.id as string;
      await http().get('/api/v1/admin/orders').set(auth).expect(200);
      await http()
        .delete(`/api/v1/admin/users/${id}/roles/SUPPORT`)
        .set(actors.SUPER_ADMIN)
        .expect(200);
      await http().get('/api/v1/admin/orders').set(auth).expect(403);
    });

    it('an account with a courier role gets no courier work in its customer app session', async () => {
      const c = await world.courier(ops, cityId);
      const customerApp = await signIn(c.phone, 'CUSTOMER_APP');
      await http().get('/api/v1/courier/me').set(customerApp).expect(403);
      await http().get('/api/v1/courier/me').set(c.auth).expect(200);
      await http().get('/api/v1/orders').set(c.auth).expect(403);
    });
  });
});
