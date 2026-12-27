import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { merchantCouriers } from '../helpers/merchant-courier.js';
import { type Auth, CRATER, marketplace, PASSWORD, rand } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';
import { secondFactor } from '../helpers/merchant-mfa.js';

/**
 * T-SEC-001, layer 2: real resources of one tenant, reached for by another holding the same
 * permission. Convention (docs/api-contracts.md): not visible to the caller → 404; a member in
 * scope without the capability → 403. Every refusal has a positive control on the same id, so a
 * 404 cannot come from a wrong fixture.
 */
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Row = [name: string, method: Method, path: () => string, body?: () => object];
type Member = 'OWNER' | 'MANAGER' | 'STAFF';

const PDF = new TextEncoder().encode('%PDF-1.7\n% test document\n%%EOF\n');
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);

describe('Authorization: resource ownership across tenants (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let dispatch: DispatchService;
  let ops: Auth;

  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  const ids: Record<string, string> = {};
  const auths: Record<string, Auth> = {};
  let priced: Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;

  function send(auth: Auth, method: Method, path: string, body?: object) {
    const request = http()[method](`/api/v1${path}`).set(auth).set('Idempotency-Key', key());
    return body ? request.send(body) : request;
  }

  const offer = () => ({
    name: 'Ten percent',
    discountType: 'PERCENTAGE',
    rateBps: 1000,
    budgetMinor: '1000000',
    startsAt: new Date().toISOString(),
    endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  });

  const outcome = async (auth: Auth, method: Method, path: string, body?: object) => {
    const res = await send(auth, method, path, body);
    return { status: res.status, code: res.body?.error?.code as string | undefined };
  };

  async function upload(auth: Auth, purpose: string, contentType: string, bytes: Uint8Array) {
    const ticket = (
      await send(auth, 'post', '/files/uploads', {
        purpose,
        contentType,
        sizeBytes: bytes.byteLength,
      }).expect(201)
    ).body.data;
    const put = await fetch(ticket.uploadUrl, {
      method: 'PUT',
      body: bytes,
      headers: ticket.headers,
    });
    expect(put.status).toBe(200);
    await send(auth, 'post', `/files/${ticket.fileId}/complete`).expect(200);
    return ticket.fileId as string;
  }

  /** A member invited by the platform to one merchant, signed in to the merchant portal. */
  async function member(merchantId: string, role: Member, storeIds?: string[]) {
    const email = `member-${rand()}@example.test`;
    const invite = await send(ops, 'post', `/admin/merchants/${merchantId}/invitations`, {
      email,
      role,
      ...(storeIds ? { storeIds } : { allBranches: true }),
    }).expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token: invite.body.data.token, password: PASSWORD, displayName: role })
      .expect(200);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(200);
    const auth = await secondFactor(app, email, login.body.data);
    const row = await world.prisma.merchantMember.findFirstOrThrow({
      where: { merchantId, user: { email } },
    });
    return { auth, email, memberId: row.id, userId: row.userId };
  }

  beforeAll(async () => {
    app = await createTestApp();
    world = marketplace(app);
    orders = ordering(world);
    dispatch = app.get(DispatchService);
    ops = await world.staff('OPS_ADMIN');
    priced = await orders.pricedShop(ops);

    // Merchant A: the priced shop, a second branch, a manager and a clerk of the first branch.
    const a = priced.shop;
    auths.ownerA = a.owner;
    ids.merchantA = a.merchantId;
    ids.storeA = a.storeId;
    ids.productA = priced.productId;
    ids.storeA2 = (
      await send(ops, 'post', `/admin/merchants/${a.merchantId}/stores`, {
        name: `Second ${rand()}`,
        kind: 'RESTAURANT',
        cityId: priced.geo.cityId,
        addressText: 'Crater, second branch',
        location: CRATER,
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 15,
      }).expect(201)
    ).body.data.id;
    const manager = await member(a.merchantId, 'MANAGER', [a.storeId]);
    const clerk = await member(a.merchantId, 'STAFF', [a.storeId]);
    auths.managerA = manager.auth;
    auths.staffA = clerk.auth;
    ids.memberStaffA = clerk.memberId;
    ids.categoryA = (
      await world.prisma.product.findUniqueOrThrow({ where: { id: priced.productId } })
    ).categoryId;
    const closed = await send(a.owner, 'post', `/merchant/stores/${a.storeId}/closures`, {
      startsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 31 * 86_400_000).toISOString(),
      reason: 'Holiday',
    }).expect(201);
    ids.closureA = closed.body.data.closures[0].id;
    await send(ops, 'patch', `/admin/stores/${a.storeId}/inventory-mode`, {
      inventoryMode: 'TRACKED',
    }).expect(200);
    ids.itemA = (
      await world.prisma.inventoryItem.findFirstOrThrow({ where: { storeId: a.storeId } })
    ).id;
    await send(a.owner, 'post', `/merchant/stores/${a.storeId}/inventory/${ids.itemA}/adjust`, {
      onHand: 50,
      reason: 'Opening count',
    }).expect(201);
    ids.documentFileA = await upload(a.owner, 'MERCHANT_DOCUMENT', 'application/pdf', PDF);
    ids.documentA = (
      await send(a.owner, 'post', `/merchant/merchants/${a.merchantId}/documents`, {
        fileId: ids.documentFileA,
        type: 'COMMERCIAL_REGISTRATION',
      }).expect(201)
    ).body.data.id;

    // Merchant A's own courier, and a nomination still waiting.
    const couriers = merchantCouriers(world);
    ids.merchantCourierA = (
      await couriers.merchantCourier(ops, a, { storeIds: [a.storeId] })
    ).userId;
    const invitee = await world.customer();
    auths.inviteeA = invitee.auth;
    ids.nominationA = (
      await couriers
        .nominate(a.owner, a.merchantId, invitee.phone, { storeIds: [a.storeId] })
        .expect(201)
    ).body.data.id;

    // An offer of merchant A's first branch (ADR-0048).
    await orders.setPolicy(
      await world.staff('FINANCE'),
      'promotions.limits',
      'MARKET',
      priced.geo.marketId,
      { maxOfferRateBps: 5000, maxOfferDays: 60 },
    );
    ids.promoA = (
      await send(a.owner, 'post', `/merchant/stores/${a.storeId}/offers`, offer()).expect(201)
    ).body.data.id;

    // Merchant B in the same market.
    const b = await world.merchantWithStore(ops, priced.geo);
    auths.ownerB = b.owner;
    ids.merchantB = b.merchantId;
    ids.storeB = b.storeId;

    // Customers: A has an address, a placed order and a filled cart again; B has nothing of A's.
    const customerA = await world.customer();
    auths.customerA = customerA.auth;
    auths.customerB = (await world.customer()).auth;
    const placed = await orders.placeOrder(a, priced.productId, { customer: customerA });
    ids.orderA = placed.orderId;
    ids.addressA = (
      await world.prisma.address.findFirstOrThrow({ where: { userId: customerA.userId } })
    ).id;
    const cart = await send(customerA.auth, 'post', '/cart/items', {
      storeId: a.storeId,
      productId: priced.productId,
      quantity: 1,
    }).expect(201);
    ids.cartItemA = cart.body.data.items[0].id;
    ids.quoteA = (
      await send(customerA.auth, 'post', '/checkout/quote', {
        addressId: ids.addressA,
        paymentMethod: 'CASH',
      }).expect(201)
    ).body.data.quoteId;
    ids.sessionA = (await send(customerA.auth, 'get', '/me/sessions').expect(200)).body.data[0].id;
    ids.notificationA = (
      await world.prisma.notification.create({
        data: {
          userId: customerA.userId,
          app: 'CUSTOMER_APP',
          type: 'ORDER_ACCEPTED',
          sourceMessageId: randomUUID(),
        },
      })
    ).id;
    ids.challengeA = (
      await send(customerA.auth, 'post', '/me/email/change', {
        value: `new-${rand()}@example.test`,
        currentPassword: PASSWORD,
      }).expect(202)
    ).body.data.challengeId;

    // Couriers: A is offered the order, B is a bystander in the same city.
    const courierA = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    auths.courierA = courierA.auth;
    ids.courierA = courierA.userId;
    ids.courierDocA = await upload(courierA.auth, 'COURIER_DOCUMENT', 'application/pdf', PDF);
    await orders.merchant(a.owner, ids.orderA, 'accept').expect(200);
    const delivery = await world.prisma.delivery.findFirstOrThrow({
      where: { orderId: ids.orderA },
    });
    ids.deliveryA = delivery.id;
    await dispatch.startDue(delivery.id);
    ids.offerA = (
      await world.prisma.deliveryOffer.findFirstOrThrow({
        where: { deliveryId: delivery.id, status: 'PENDING' },
      })
    ).id;
    auths.courierB = (await world.courier(ops, priced.geo.cityId)).auth;
  }, 180_000);

  afterAll(async () => {
    await app.close();
  });

  describe("another customer's data is not there (404)", () => {
    const address = () => `/me/addresses/${ids.addressA}`;
    const order = () => `/orders/${ids.orderA}`;
    const rows: Row[] = [
      ['read an address', 'get', address],
      ['change an address', 'patch', address, () => ({ label: 'Stolen' })],
      ['delete an address', 'delete', address],
      ['make an address default', 'post', () => `${address()}/default`],
      ['read an order', 'get', order],
      ['read order history', 'get', () => `${order()}/status-history`],
      ['read a receipt', 'get', () => `${order()}/receipt`],
      ['see where the order is', 'get', () => `${order()}/tracking`],
      ['read a review', 'get', () => `${order()}/review`],
      ['write a review', 'put', () => `${order()}/review`, () => ({ storeRating: 1 })],
      ['cancel an order', 'post', () => `${order()}/cancel`, () => ({})],
      ['order again', 'post', () => `${order()}/reorder`, () => ({ replaceCart: true })],
      ['accept a changed order', 'post', () => `${order()}/amendment/approve`, () => ({})],
      ['decline a changed order', 'post', () => `${order()}/amendment/decline`, () => ({})],
      ['read the delivery-code state', 'get', () => `${order()}/delivery-pin`],
      ['issue a delivery code', 'post', () => `${order()}/delivery-pin`],
      [
        'answer about the cash',
        'post',
        () => `${order()}/cash-answer`,
        () => ({ answer: 'CORRECT', recordedMinor: '0' }),
      ],
      ['read a quote', 'get', () => `/checkout/quotes/${ids.quoteA}`],
      [
        'quote to an address',
        'post',
        () => '/checkout/quote',
        () => ({ addressId: ids.addressA, paymentMethod: 'CASH' }),
      ],
      [
        'change a cart line',
        'patch',
        () => `/cart/items/${ids.cartItemA}`,
        () => ({ quantity: 9 }),
      ],
      ['remove a cart line', 'delete', () => `/cart/items/${ids.cartItemA}`],
      ['end a session', 'delete', () => `/me/sessions/${ids.sessionA}`],
      ['read a notification', 'post', () => `/me/notifications/${ids.notificationA}/read`],
    ];

    beforeAll(async () => {
      // B needs a cart of their own, or the quote stops at CART_EMPTY before the address.
      await send(auths.customerB!, 'post', '/cart/items', {
        storeId: ids.storeA,
        productId: ids.productA,
        quantity: 1,
      }).expect(201);
    });

    it.each(rows.map(([n, m, p, b]) => [n, m, p, b] as const))(
      'customer B cannot %s of customer A',
      async (_, method, path, body) => {
        const res = await outcome(auths.customerB!, method, path(), body?.());
        expect(res.status).toBe(404);
      },
    );

    it("customer B cannot order with A's quote or address", async () => {
      const res = await outcome(auths.customerB!, 'post', '/orders', {
        quoteId: ids.quoteA,
        addressId: ids.addressA,
        paymentMethod: 'CASH',
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    });

    it("customer B cannot confirm A's verification code", async () => {
      const res = await outcome(
        auths.customerB!,
        'post',
        `/me/verifications/${ids.challengeA}/confirm`,
        { code: '000000' },
      );
      expect([404, 422]).toContain(res.status);
      const challenge = await world.prisma.verificationChallenge.findUniqueOrThrow({
        where: { id: ids.challengeA },
      });
      expect(challenge.attempts).toBe(0); // nor burn A's attempts
    });

    it("B's lists hold nothing of A's, and A still has everything", async () => {
      for (const path of ['/orders', '/me/addresses', '/me/notifications', '/me/sessions']) {
        const res = await send(auths.customerB!, 'get', path).expect(200);
        const text = JSON.stringify(res.body.data);
        for (const id of [ids.orderA!, ids.addressA!, ids.notificationA!, ids.sessionA!]) {
          expect(text).not.toContain(id);
        }
      }
      const a = auths.customerA!;
      const kept = await send(a, 'get', address()).expect(200);
      expect(kept.body.data.label).toBe('Home');
      await send(a, 'get', order()).expect(200);
      await send(a, 'get', `${order()}/status-history`).expect(200);
      await send(a, 'get', `${order()}/tracking`).expect(200);
      await send(a, 'get', `/checkout/quotes/${ids.quoteA}`).expect(200);
      const cart = await send(a, 'get', '/cart').expect(200);
      expect(cart.body.data.items[0]).toMatchObject({ id: ids.cartItemA, quantity: 1 });
    });
  });

  describe('a courier nomination belongs to the person with that phone', () => {
    it('nobody else sees it, accepts it or declines it (404)', async () => {
      for (const auth of [auths.customerB!, auths.courierB!]) {
        const listed = await send(auth, 'get', '/courier/nominations').expect(200);
        expect(JSON.stringify(listed.body.data)).not.toContain(ids.nominationA!);
        for (const action of ['accept', 'decline']) {
          const path = `/courier/nominations/${ids.nominationA}/${action}`;
          expect((await outcome(auth, 'post', path, {})).status).toBe(404);
        }
      }
      const mine = await send(auths.inviteeA!, 'get', '/courier/nominations').expect(200);
      expect(JSON.stringify(mine.body.data)).toContain(ids.nominationA!);
    });
  });

  describe("another courier's work and files", () => {
    it.each(['accept', 'decline'])("courier B cannot %s courier A's offer", async (action) => {
      const res = await outcome(
        auths.courierB!,
        'post',
        `/courier/offers/${ids.offerA}/${action}`,
        {},
      );
      expect(res).toEqual({ status: 409, code: 'OFFER_NOT_AVAILABLE' });
    });

    it('courier A accepts their own offer', async () => {
      await send(auths.courierA!, 'post', `/courier/offers/${ids.offerA}/accept`, {}).expect(200);
    });

    const actions: [string, object][] = [
      ['arrived', {}],
      ['picked-up', {}],
      ['departed', {}],
      ['delivered', { collectedMinor: '170000' }],
      ['failed', { cause: 'CUSTOMER_REFUSED' }],
      ['release', {}],
    ];

    it.each(actions)("courier B cannot report %s on A's delivery (404)", async (action, body) => {
      const path = `/courier/deliveries/${ids.deliveryA}/${action}`;
      expect((await outcome(auths.courierB!, 'post', path, body)).status).toBe(404);
    });

    it("courier B and everyone else cannot reach A's incident evidence", async () => {
      const path = `/courier/deliveries/${ids.deliveryA}/incident-evidence`;
      expect((await outcome(auths.courierB!, 'get', path)).status).toBe(404);
      for (const auth of [auths.customerB!, auths.ownerA!]) {
        expect((await outcome(auth, 'get', path)).status).toBe(403);
      }
    });

    it('courier B sees no delivery, offer or earnings of A', async () => {
      for (const path of [
        '/courier/deliveries/current',
        '/courier/offers/current',
        `/courier/earnings?since=${new Date(Date.now() - 86_400_000).toISOString()}`,
        '/courier/me',
      ]) {
        const res = await send(auths.courierB!, 'get', path).expect(200);
        const text = JSON.stringify(res.body.data);
        expect(text).not.toContain(ids.deliveryA!);
        expect(text).not.toContain(ids.courierA!);
      }
      const own = await send(auths.courierA!, 'get', '/courier/deliveries/current').expect(200);
      expect(JSON.stringify(own.body.data)).toContain(ids.deliveryA!);
    });

    it("a courier's document is invisible to another courier and to customers", async () => {
      for (const auth of [auths.courierB!, auths.customerB!, auths.ownerA!]) {
        expect((await outcome(auth, 'get', `/files/${ids.courierDocA}`)).status).toBe(404);
        expect((await outcome(auth, 'delete', `/files/${ids.courierDocA}`)).status).toBe(404);
        expect((await outcome(auth, 'post', `/files/${ids.courierDocA}/complete`)).status).toBe(
          404,
        );
      }
      await send(auths.courierA!, 'get', `/files/${ids.courierDocA}`).expect(200);
    });
  });

  describe("another account's support tickets and the order behind them (404)", () => {
    const requesters = [
      ['customer', 'customerA', 'customerB'],
      ['merchant', 'ownerA', 'ownerB'],
      ['courier', 'courierA', 'courierB'],
    ] as const;
    const ticket = (body: object = {}) => ({
      category: 'ORDER',
      subject: 'About this order',
      body: 'Please look',
      orderId: ids.orderA,
      ...body,
    });

    beforeAll(async () => {
      // courierA has accepted the order's delivery by now (above).
      for (const [, mine] of requesters) {
        ids[`ticket-${mine}`] = (
          await send(auths[mine]!, 'post', '/support/tickets', ticket()).expect(201)
        ).body.data.id;
      }
    });

    it.each(requesters)('%s: another one cannot read, answer or list it', async (_, a, b) => {
      const path = () => `/support/tickets/${ids[`ticket-${a}`]}`;
      const missing = { status: 404, code: 'SUPPORT_TICKET_NOT_FOUND' };
      expect(await outcome(auths[b]!, 'get', path())).toEqual(missing);
      expect(await outcome(auths[b]!, 'post', `${path()}/messages`, { body: 'x' })).toEqual(
        missing,
      );
      const listed = await send(auths[b]!, 'get', '/support/tickets').expect(200);
      expect(JSON.stringify(listed.body.data)).not.toContain(ids[`ticket-${a}`]);
      await send(auths[a]!, 'get', path()).expect(200);
      await send(auths[a]!, 'post', `${path()}/messages`, { body: 'still here' }).expect(201);
    });

    it.each(requesters)('%s: another one cannot open a ticket on the order', async (_, __, b) => {
      expect(await outcome(auths[b]!, 'post', '/support/tickets', ticket())).toEqual({
        status: 404,
        code: 'ORDER_NOT_FOUND',
      });
    });

    it("a ticket is its author's, not their team's", async () => {
      const path = `/support/tickets/${ids['ticket-ownerA']}`;
      expect((await outcome(auths.managerA!, 'get', path)).status).toBe(404);
      // The manager of the order's branch may open their own.
      await send(auths.managerA!, 'post', '/support/tickets', ticket()).expect(201);
    });
  });

  describe("another merchant's branches, menu, orders, team and documents", () => {
    const store =
      (tail = '') =>
      () =>
        `/merchant/stores/${ids.storeA}${tail}`;
    const team = (tail: string) => () => `/merchant/merchants/${ids.merchantA}${tail}`;
    const order =
      (tail = '') =>
      () =>
        `/merchant/orders/${ids.orderA}${tail}`;
    const soon = () => ({
      startsAt: new Date(Date.now() + 40 * 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 41 * 86_400_000).toISOString(),
      reason: 'Holiday',
    });
    const hours = () => ({ intervals: [{ dayOfWeek: 1, opens: '08:00', closes: '20:00' }] });

    /** Merchant routes that name a resource of merchant A, and who in A may use each. */
    const rows: [...Row, allowed: Member[]][] = [];
    const all: Member[] = ['OWNER', 'MANAGER', 'STAFF'];
    const managing: Member[] = ['OWNER', 'MANAGER'];
    const owner: Member[] = ['OWNER'];
    const add = (
      allowed: Member[],
      method: Method,
      path: () => string,
      name: string,
      body?: () => object,
    ) => rows.push([name, method, path, body, allowed]);

    add(all, 'get', store(), 'read the branch');
    add(all, 'get', store('/coverage'), 'read coverage');
    add(managing, 'get', store('/reviews'), 'read reviews');
    add(managing, 'get', store('/sales?days=7'), 'read sales');
    add(managing, 'patch', store(), 'change settings', () => ({ name: 'Taken over' }));
    add(managing, 'post', store('/status'), 'pause the branch', () => ({ status: 'PAUSED' }));
    add(managing, 'put', store('/hours'), 'replace hours', hours);
    add(managing, 'post', store('/closures'), 'add a closure', soon);
    add(managing, 'delete', () => store(`/closures/${ids.closureA}`)(), 'remove a closure');
    add(all, 'put', store('/busy'), 'set busy mode', () => ({ minutes: 10 }));
    add(all, 'get', store('/catalog'), 'read the catalog');
    const sheet = () => ({
      fileBase64: Buffer.from('category,name,price\nSides,Fries,5\n').toString('base64'),
    });
    add(managing, 'get', store('/catalog/import/file'), 'download the catalog file');
    add(managing, 'post', store('/catalog/import/preview'), 'preview a catalog file', sheet);
    add(managing, 'post', store('/categories'), 'add a category', () => ({ name: 'Intruder' }));
    add(
      managing,
      'patch',
      () => store(`/categories/${ids.categoryA}`)(),
      'rename a category',
      () => ({ name: 'Renamed' }),
    );
    add(managing, 'post', store('/products'), 'add a product', () => ({
      categoryId: ids.categoryA,
      name: 'Intruder',
      priceMinor: '100',
    }));
    add(
      managing,
      'patch',
      () => store(`/products/${ids.productA}`)(),
      'reprice a product',
      () => ({ priceMinor: '1' }),
    );
    add(
      all,
      'put',
      () => store(`/products/${ids.productA}/availability`)(),
      'change availability',
      () => ({ available: true }),
    );
    add(managing, 'delete', () => store(`/products/${ids.productA}`)(), 'delete a product');
    add(all, 'get', store('/inventory'), 'read stock');
    add(
      managing,
      'post',
      () => store(`/inventory/${ids.itemA}/adjust`)(),
      'adjust stock',
      () => ({ onHand: 40, reason: 'Recount' }),
    );
    add(managing, 'get', store('/offers'), 'list offers');
    add(managing, 'get', () => store(`/offers/${ids.promoA}`)(), 'read an offer');
    add(managing, 'post', store('/offers'), 'draft an offer', offer);
    // In this order, so that the allowed role walks the offer through its states.
    for (const [version, step] of ['activate', 'pause', 'resume', 'budget', 'end'].entries()) {
      add(
        managing,
        'post',
        () => store(`/offers/${ids.promoA}/${step}`)(),
        `${step} of the offer`,
        () => ({
          expectedVersion: version,
          ...(step === 'budget' ? { budgetMinor: '2000000' } : {}),
        }),
      );
    }
    add(owner, 'get', team('/members'), 'list the team');
    // Settlement statements: the owner only, never a branch member (their content and the
    // drafts are covered in settlement-statements.int-spec.ts).
    add(owner, 'get', team('/settlements'), 'list settlement statements');
    add(owner, 'get', team(`/settlements/${randomUUID()}`), 'read a settlement statement');
    add(all, 'get', team('/account'), 'read what the merchant owes');
    add(owner, 'post', team('/invitations'), 'invite a member', () => ({
      email: `x-${rand()}@example.test`,
      role: 'STAFF',
      allBranches: true,
    }));
    add(owner, 'delete', () => team(`/members/${ids.memberStaffA}`)(), 'remove a member');
    add(owner, 'get', team('/documents'), 'list documents');
    add(owner, 'post', team('/documents'), 'add a document', () => ({
      fileId: ids.documentFileA,
      type: 'OTHER',
    }));
    add(owner, 'get', () => team(`/documents/${ids.documentA}/download`)(), 'download a document');
    add(managing, 'get', team('/couriers'), 'list the couriers');
    add(managing, 'get', team('/couriers/nominations'), 'list courier nominations');
    add(managing, 'post', team('/couriers/nominations'), 'nominate a courier', () => ({
      phone: `+96777${String(rand() % 10_000_000).padStart(7, '0')}`,
      allBranches: false,
      storeIds: [ids.storeA],
      vehicleType: 'MOTORCYCLE',
    }));
    add(
      managing,
      'post',
      () => team(`/couriers/nominations/${ids.nominationA}/revoke`)(),
      'revoke a nomination',
    );
    add(
      managing,
      'post',
      () => team(`/couriers/${ids.merchantCourierA}/end`)(),
      "end a courier's work",
      () => ({ reason: 'Not needed any more' }),
    );
    add(all, 'get', () => `/merchant/orders?storeId=${ids.storeA}`, 'list orders');
    add(all, 'get', order(), 'read an order');
    add(all, 'get', order('/receipt'), 'read a receipt');
    for (const step of ['accept', 'start-preparing', 'ready']) {
      add(all, 'post', order(`/${step}`), `${step} an order`, () => ({}));
    }
    add(all, 'post', order('/reject'), 'reject an order', () => ({ reasonCode: 'OUT_OF_STOCK' }));

    it.each(rows)('merchant B cannot %s of merchant A (404)', async (_, method, path, body) => {
      expect((await outcome(auths.ownerB!, method, path(), body?.())).status).toBe(404);
    });

    it('the owner reads their own settlement statements, not an unknown one', async () => {
      await send(auths.ownerA!, 'get', team('/settlements')()).expect(200);
      const unknown = await outcome(auths.ownerA!, 'get', team(`/settlements/${randomUUID()}`)());
      expect(unknown).toEqual({ status: 404, code: 'SETTLEMENT_STATEMENT_NOT_FOUND' });
    });

    it("another merchant's order answers exactly like an unknown one", async () => {
      for (const [method, tail, body] of [
        ['get', '', undefined],
        ['post', '/accept', {}],
      ] as const) {
        const foreign = await outcome(auths.ownerB!, method, order(tail)(), body);
        const unknown = await outcome(
          auths.ownerB!,
          method,
          `/merchant/orders/${randomUUID()}${tail}`,
          body,
        );
        expect(foreign).toEqual(unknown);
      }
    });

    it("A's ids under B's own branch or merchant are not found either", async () => {
      const own = `/merchant/stores/${ids.storeB}`;
      const attempts: [Method, string, object?][] = [
        ['patch', `${own}/categories/${ids.categoryA}`, { name: 'Renamed' }],
        ['patch', `${own}/products/${ids.productA}`, { priceMinor: '1' }],
        ['delete', `${own}/products/${ids.productA}`],
        ['put', `${own}/products/${ids.productA}/availability`, { available: false }],
        ['post', `${own}/inventory/${ids.itemA}/adjust`, { onHand: 0, reason: 'Recount' }],
        ['delete', `${own}/closures/${ids.closureA}`],
        ['get', `${own}/offers/${ids.promoA}`],
        ['post', `${own}/offers/${ids.promoA}/end`, { expectedVersion: 5 }],
        ['delete', `/merchant/merchants/${ids.merchantB}/members/${ids.memberStaffA}`],
        ['get', `/merchant/merchants/${ids.merchantB}/documents/${ids.documentA}/download`],
        [
          'post',
          `/merchant/merchants/${ids.merchantB}/couriers/nominations/${ids.nominationA}/revoke`,
        ],
        [
          'post',
          `/merchant/merchants/${ids.merchantB}/couriers/${ids.merchantCourierA}/end`,
          { reason: 'Not ours' },
        ],
      ];
      for (const [method, path, body] of attempts) {
        const res = await outcome(auths.ownerB!, method, path, body);
        expect([path, res.status]).toEqual([path, 404]);
      }
      // A file of A's cannot be attached to B, nor read through the file routes.
      const attach = await outcome(
        auths.ownerB!,
        'post',
        `/merchant/merchants/${ids.merchantB}/documents`,
        { fileId: ids.documentFileA, type: 'OTHER' },
      );
      expect(attach.code).toBe('FILE_NOT_ATTACHABLE');
      expect((await outcome(auths.ownerB!, 'get', `/files/${ids.documentFileA}`)).status).toBe(404);
    });

    it('a member of one branch does not reach another branch of the same merchant', async () => {
      const other = `/merchant/stores/${ids.storeA2}`;
      for (const auth of [auths.managerA!, auths.staffA!]) {
        for (const path of [other, `${other}/catalog`, `${other}/inventory`]) {
          expect((await outcome(auth, 'get', path)).status).toBe(404);
        }
        const list = await outcome(auth, 'get', `/merchant/orders?storeId=${ids.storeA2}`);
        expect(list.status).toBe(404);
        const mine = await send(auth, 'get', '/merchant/memberships').expect(200);
        expect(JSON.stringify(mine.body.data)).not.toContain(ids.storeA2!);
      }
      await send(auths.ownerA!, 'get', other).expect(200);
    });

    // Refusals first, then the same requests by the roles that hold the capability. Rows that
    // destroy a fixture come late for the allowed role by using the weakest allowed one once.
    it.each(['MANAGER', 'STAFF'] as const)(
      'a %s is refused (403) what the role does not include',
      async (role) => {
        const auth = role === 'MANAGER' ? auths.managerA! : auths.staffA!;
        const wrong: string[] = [];
        for (const [name, method, path, body, allowed] of rows) {
          if (allowed.includes(role)) continue;
          const res = await outcome(auth, method, path(), body?.());
          if (res.status !== 403 || res.code !== 'FORBIDDEN') {
            wrong.push(`${name} → ${res.status} ${res.code ?? ''}`);
          }
        }
        expect(wrong).toEqual([]);
      },
    );

    it.each(['STAFF', 'MANAGER'] as const)('a %s may do what the role includes', async (role) => {
      const auth = role === 'MANAGER' ? auths.managerA! : auths.staffA!;
      const wrong: string[] = [];
      for (const [name, method, path, body, allowed] of rows) {
        // Destructive or order-changing requests are left to the lifecycle suites, and a receipt
        // needs a delivered order (order-receipt.int-spec.ts).
        if (!allowed.includes(role) || method === 'delete' || /(an order|a receipt)$/.test(name))
          continue;
        const res = await outcome(auth, method, path(), body?.());
        if (res.status >= 300) wrong.push(`${name} → ${res.status} ${res.code ?? ''}`);
      }
      await send(auth, 'get', order()()).expect(200);
      expect(wrong).toEqual([]);
    });

    it('an owner cannot appoint another owner', async () => {
      const res = await outcome(auths.ownerA!, 'post', team('/invitations')(), {
        email: `o-${rand()}@example.test`,
        role: 'OWNER',
        allBranches: true,
      });
      expect(res).toEqual({ status: 403, code: 'FORBIDDEN' });
    });

    it('a suspended merchant can read but not change', async () => {
      const b = `/admin/merchants/${ids.merchantB}/status`;
      await send(ops, 'post', b, { status: 'SUSPENDED', reason: 'authorization test' }).expect(200);
      await send(auths.ownerB!, 'get', `/merchant/stores/${ids.storeB}`).expect(200);
      const res = await outcome(auths.ownerB!, 'patch', `/merchant/stores/${ids.storeB}`, {
        name: 'While suspended',
      });
      expect(res).toEqual({ status: 403, code: 'MERCHANT_NOT_ACTIVE' });
      await send(ops, 'post', b, { status: 'ACTIVE', reason: 'authorization test' }).expect(200);
    });

    it('the return of a failed delivery is confirmed by its own branch only', async () => {
      await send(auths.ownerA!, 'post', order('/start-preparing')(), {});
      await send(auths.ownerA!, 'post', order('/ready')(), {});
      for (const step of ['arrived', 'picked-up', 'departed']) {
        await send(
          auths.courierA!,
          'post',
          `/courier/deliveries/${ids.deliveryA}/${step}`,
          {},
        ).expect(200);
      }
      await send(auths.courierA!, 'post', `/courier/deliveries/${ids.deliveryA}/failed`, {
        cause: 'CUSTOMER_REFUSED',
      }).expect(200);
      const path = order('/confirm-return')();
      const foreign = await outcome(auths.ownerB!, 'post', path);
      const unknown = await outcome(
        auths.ownerB!,
        'post',
        `/merchant/orders/${randomUUID()}/confirm-return`,
      );
      expect(foreign.status).toBe(404);
      expect(foreign).toEqual(unknown);
      await send(auths.staffA!, 'post', path).expect(200);
    });
  });

  describe('courier earnings hold the own completed deliveries only', () => {
    type Done = { auth: Auth; userId: string; deliveryId: string };
    const done: Done[] = [];

    /** A new courier, the only one online in the city, delivers one cash order. */
    async function deliverOne(
      shop: Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>,
    ) {
      const courier = await world.courier(ops, shop.geo.cityId, { online: true, location: near });
      const { orderId } = await orders.placeOrder(shop.shop, shop.productId);
      await orders.merchant(shop.shop.owner, orderId, 'accept').expect(200);
      const delivery = await world.prisma.delivery.findFirstOrThrow({ where: { orderId } });
      await dispatch.startDue(delivery.id);
      const offer = await world.prisma.deliveryOffer.findFirstOrThrow({
        where: { deliveryId: delivery.id, courierId: courier.userId, status: 'PENDING' },
      });
      await send(courier.auth, 'post', `/courier/offers/${offer.id}/accept`, {}).expect(200);
      await orders.merchant(shop.shop.owner, orderId, 'start-preparing').expect(200);
      await orders.merchant(shop.shop.owner, orderId, 'ready').expect(200);
      const step = (action: string, body: object = {}) =>
        send(courier.auth, 'post', `/courier/deliveries/${delivery.id}/${action}`, body).expect(
          200,
        );
      for (const action of ['arrived', 'picked-up', 'departed']) await step(action);
      const order = await world.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
      await step('delivered', { collectedMinor: order.payableMinor.toString() });
      await send(courier.auth, 'put', '/courier/me/availability', { available: false }).expect(200);
      done.push({ auth: courier.auth, userId: courier.userId, deliveryId: delivery.id });
    }

    beforeAll(async () => {
      const shop = await orders.pricedShop(ops); // its own market and city
      await deliverOne(shop);
      await deliverOne(shop);
    }, 120_000);

    it.each([0, 1])("courier %i never sees the other courier's delivery", async (i) => {
      const [own, other] = [done[i]!, done[1 - i]!];
      const since = new Date(Date.now() - 86_400_000).toISOString();
      const res = await send(own.auth, 'get', `/courier/earnings?since=${since}`).expect(200);
      expect(res.body.data.count).toBe(1);
      expect(res.body.data.totalMinor).toBe(res.body.data.deliveries[0].payoutMinor);
      const listed = (res.body.data.deliveries as { deliveryId: string }[]).map(
        (d) => d.deliveryId,
      );
      expect(listed).toEqual([own.deliveryId]);
      expect(JSON.stringify(res.body.data)).not.toContain(other.deliveryId);
    });

    it("a courier never reaches another courier's cash hand-in (T-SETTLEMENT-009)", async () => {
      const [a, b] = [done[0]!, done[1]!];
      const finance = await world.staff('FINANCE');
      const payment = await world.prisma.payment.findFirstOrThrow({
        where: { collectedBy: a.userId },
      });
      const recorded = await send(finance, 'post', `/admin/couriers/${a.userId}/cash/handovers`, {
        paymentIds: [payment.id],
        amountMinor: payment.collectedMinor!.toString(),
      }).expect(200);
      const id = recorded.body.data.recordedHandInId as string;
      expect(
        await outcome(b.auth, 'post', `/courier/cash/hand-ins/${id}/answer`, {
          answer: 'CONFIRMED',
        }),
      ).toEqual({ status: 404, code: 'HAND_IN_NOT_FOUND' });
      for (const path of ['/courier/cash', '/courier/cash/hand-ins']) {
        const res = await send(b.auth, 'get', path).expect(200);
        const text = JSON.stringify(res.body.data);
        expect(text).not.toContain(id);
        expect(text).not.toContain(payment.orderId);
      }
      expect(
        (await outcome(finance, 'get', `/admin/couriers/${b.userId}/cash/handovers/${id}`)).status,
      ).toBe(404);
      expect(
        (await send(a.auth, 'get', '/courier/cash').expect(200)).body.data.awaitingAnswer,
      ).toHaveLength(1);
    });
  });

  describe('a courier or merchant the platform has refused', () => {
    it('a courier suspended as a courier cannot go online', async () => {
      const c = await world.courier(ops, priced.geo.cityId, { online: true });
      await send(ops, 'post', `/admin/couriers/${c.userId}/suspend`, {
        reason: 'authorization test',
      }).expect(200);
      const res = await outcome(c.auth, 'put', '/courier/me/availability', { available: true });
      expect([401, 403]).toContain(res.status);
    });

    it('a rejected merchant has nothing left in the portal (404)', async () => {
      const shop = await world.merchantWithStore(ops, priced.geo);
      await send(ops, 'post', `/admin/merchants/${shop.merchantId}/status`, {
        status: 'SUSPENDED',
        reason: 'authorization test',
      }).expect(200);
      // The state machine decides how a merchant becomes REJECTED; only the access rule matters.
      await world.prisma.merchant.update({
        where: { id: shop.merchantId },
        data: { status: 'REJECTED' },
      });
      for (const path of [
        `/merchant/stores/${shop.storeId}`,
        `/merchant/stores/${shop.storeId}/catalog`,
        `/merchant/orders?storeId=${shop.storeId}`,
        `/merchant/merchants/${shop.merchantId}/members`,
      ]) {
        expect([path, (await outcome(shop.owner, 'get', path)).status]).toEqual([path, 404]);
      }
    });
  });

  describe('a former or limited member loses what they uploaded for the merchant', () => {
    async function productImage(auth: Auth) {
      const fileId = await upload(auth, 'PRODUCT_IMAGE', 'image/png', PNG);
      await send(auth, 'patch', `/merchant/stores/${ids.storeA}/products/${ids.imageProduct}`, {
        imageFileId: fileId,
      }).expect(200);
      return fileId;
    }

    beforeAll(async () => {
      ids.imageProduct = (
        await send(auths.ownerA!, 'post', `/merchant/stores/${ids.storeA}/products`, {
          categoryId: ids.categoryA,
          name: 'Pictured',
          priceMinor: '100',
        }).expect(201)
      ).body.data.id;
    });

    it("a removed manager cannot delete the picture on the merchant's product", async () => {
      // Also a member elsewhere, so the account keeps its merchant portal session.
      const gone = await member(ids.merchantA!, 'MANAGER', [ids.storeA!]);
      const invite = await send(ops, 'post', `/admin/merchants/${ids.merchantB}/invitations`, {
        email: gone.email,
        role: 'STAFF',
        allBranches: true,
      }).expect(201);
      await world.prisma.user.update({
        where: { id: gone.userId },
        data: { emailVerifiedAt: new Date() },
      });
      await send(gone.auth, 'post', '/me/merchant-invitations/accept', {
        token: invite.body.data.token,
      }).expect(200);
      const fileId = await productImage(gone.auth);
      await send(
        auths.ownerA!,
        'delete',
        `/merchant/merchants/${ids.merchantA}/members/${gone.memberId}`,
      ).expect(200);

      expect((await outcome(gone.auth, 'delete', `/files/${fileId}`)).status).toBe(404);
      const file = await world.prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } });
      expect(file.status).toBe('READY');
    });

    it('the uploader who still manages the branch can delete it', async () => {
      const fileId = await productImage(auths.managerA!);
      await send(auths.managerA!, 'delete', `/files/${fileId}`).expect(200);
    });
  });

  // T-MERCHANT-009: an application is its applicant's alone.
  it('a store application is never shown to another account', async () => {
    const applicant = await world.customer();
    const geo = await world.prisma.store.findUniqueOrThrow({
      where: { id: ids.storeA! },
      select: { cityId: true, merchant: { select: { marketId: true } } },
    });
    const sent = await send(applicant.auth, 'post', '/me/merchant-application', {
      marketId: geo.merchant.marketId,
      cityId: geo.cityId,
      storeType: 'RESTAURANT',
      name: `Applied ${rand()}`,
      addressText: 'Crater, Queen Arwa Street',
      location: CRATER,
    }).expect(201);
    const mine = await send(applicant.auth, 'get', '/me/merchant-application').expect(200);
    expect(mine.body.data.id).toBe(sent.body.data.id);

    const stranger = await world.customer();
    expect(await outcome(stranger.auth, 'get', '/me/merchant-application')).toMatchObject({
      status: 404,
    });
    const theirs = await send(auths.ownerA!, 'get', '/merchant/applications').expect(200);
    expect(theirs.body.data).toEqual([]);
    const path = `/merchant/merchants/${sent.body.data.merchantId}/members`;
    expect(await outcome(auths.ownerA!, 'get', path)).toMatchObject({ status: 404 });
  });
});
