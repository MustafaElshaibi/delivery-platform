import type { Auth, marketplace } from './marketplace.js';
import { CRATER, PASSWORD, rand } from './marketplace.js';
import { secondFactor } from './merchant-mfa.js';

type World = ReturnType<typeof marketplace>;
type Person = Awaited<ReturnType<World['customer']>>;

/**
 * Merchant couriers (T-DELIVERY-011) built through the real API: the owner nominates a phone, the
 * person accepts, Operations approves, and they sign in to the courier app.
 */
export function merchantCouriers(world: World) {
  const http = () => world.http();
  const base = (merchantId: string) => `/api/v1/merchant/merchants/${merchantId}/couriers`;

  const nominate = (
    owner: Auth,
    merchantId: string,
    phone: string,
    scope: { allBranches?: boolean; storeIds?: string[] } = {},
  ) =>
    http()
      .post(`${base(merchantId)}/nominations`)
      .set(owner)
      .send({
        phone,
        allBranches: scope.allBranches ?? !scope.storeIds,
        storeIds: scope.storeIds ?? [],
        vehicleType: 'MOTORCYCLE',
      });

  const accept = (person: Person | { auth: Auth }, nominationId: string) =>
    http().post(`/api/v1/courier/nominations/${nominationId}/accept`).set(person.auth);

  async function signInCourier(phone: string): Promise<Auth> {
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: phone, password: PASSWORD, clientType: 'COURIER_APP' })
      .expect(200);
    return { Authorization: `Bearer ${login.body.data.accessToken as string}` };
  }

  async function online(auth: Auth, location: { lat: number; lng: number } = CRATER) {
    await http()
      .put('/api/v1/courier/me/availability')
      .set(auth)
      .send({ available: true })
      .expect(200);
    await http()
      .post('/api/v1/courier/me/location')
      .set(auth)
      .send({ ...location, recordedAt: new Date().toISOString() })
      .expect(200);
  }

  /** An approved merchant courier of this merchant, signed in (online at `location` if asked). */
  async function merchantCourier(
    ops: Auth,
    shop: { merchantId: string; owner: Auth },
    options: {
      storeIds?: string[];
      online?: boolean;
      location?: { lat: number; lng: number };
    } = {},
  ) {
    const person = await world.customer();
    const n = await nominate(shop.owner, shop.merchantId, person.phone, {
      storeIds: options.storeIds,
    }).expect(201);
    await accept(person, n.body.data.id as string).expect(200);
    await http()
      .post(`/api/v1/admin/couriers/${person.userId}/approve`)
      .set(ops)
      .send({ reason: 'Documents verified' })
      .expect(200);
    const auth = await signInCourier(person.phone);
    if (options.online || options.location) await online(auth, options.location);
    return { userId: person.userId, phone: person.phone, auth, account: person.auth };
  }

  /** Staff sets how a branch delivers (only platform staff may). */
  const setMode = (
    ops: Auth,
    storeId: string,
    mode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM',
  ) =>
    http()
      .patch(`/api/v1/admin/stores/${storeId}/admin-settings`)
      .set(ops)
      .send({ deliveryMode: mode })
      .expect(200);

  /** A second ACTIVE branch of the merchant, covering its city. */
  async function addBranch(ops: Auth, merchantId: string, cityId: string): Promise<string> {
    const s = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/stores`)
      .set(ops)
      .send({
        name: `Branch ${rand()}`,
        kind: 'RESTAURANT',
        cityId,
        addressText: 'Crater, second branch',
        location: CRATER,
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 15,
      })
      .expect(201);
    return s.body.data.id as string;
  }

  /** A member with a role, limited to branches when `storeIds` is given. */
  async function member(ops: Auth, merchantId: string, role: string, storeIds?: string[]) {
    const email = `member-${rand()}@example.test`;
    const inv = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/invitations`)
      .set(ops)
      .send({ email, role, allBranches: !storeIds, ...(storeIds ? { storeIds } : {}) })
      .expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token: inv.body.data.token, password: PASSWORD, displayName: role })
      .expect(200);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(200);
    return await secondFactor(world.app, email, login.body.data);
  }

  return {
    base,
    nominate,
    accept,
    signInCourier,
    online,
    merchantCourier,
    setMode,
    addBranch,
    member,
  };
}
