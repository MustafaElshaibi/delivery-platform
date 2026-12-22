import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { messageRef } from '../../src/modules/communications/application/provider-account.js';
import { hmac } from '../../src/modules/communications/infrastructure/signatures.js';
import { vonageSignature } from '../../src/modules/communications/infrastructure/vonage.adapter.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

const BASE = 'https://api.receipts.test';
const PATH = '/api/v1/communications/receipts';
const ADMIN = '/api/v1/admin/communications';
const PHONE = '+967771234567';

describe('Delivery receipts (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: Auth;
  const http = () => request(app.getHttpServer());
  const run = randomUUID().slice(0, 8);
  const ids: Record<string, string> = {};
  const codes = {
    twilio: `tw-${run}`,
    other: `tw2-${run}`,
    vonage: `vo-${run}`,
    wa: `wa-${run}`,
  };

  const addProvider = async (code: string, adapter: string, credentials?: object) => {
    const res = await http()
      .post(`${ADMIN}/providers`)
      .set(admin)
      .send({ code, adapter, ...(credentials ? { credentials } : {}) })
      .expect(201);
    const providers = res.body.data.providers as Array<{ id: string; code: string }>;
    return providers.find((p) => p.code === code)?.id as string;
  };

  beforeAll(async () => {
    process.env.COMMUNICATION_RECEIPT_BASE_URL = `${BASE}/`;
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await prisma.messageProvider.deleteMany();
    admin = await marketplace(app).superAdmin();
    const twilio = { accountSid: 'ACstub', authToken: 'token-one', from: 'Wassel' };
    ids.twilio = await addProvider(codes.twilio, 'twilio', twilio);
    ids.other = await addProvider(codes.other, 'twilio', { ...twilio, authToken: 'token-two' });
    ids.vonage = await addProvider(codes.vonage, 'vonage', {
      apiKey: 'k',
      apiSecret: 's',
      from: 'Wassel',
      signatureSecret: 'vonage-secret',
      signatureMethod: 'sha256',
    });
    ids.wa = await addProvider(codes.wa, 'whatsapp', {
      accessToken: 't'.repeat(400),
      phoneNumberId: '1065',
      templateName: 'wassel_code',
      templateLanguage: 'ar',
      appSecret: 'app-secret',
      verifyToken: 'verify-me',
    });
  });

  afterAll(async () => {
    await prisma.messageProvider.deleteMany();
    delete process.env.COMMUNICATION_RECEIPT_BASE_URL;
    await app.close();
  });

  const attempt = (
    providerCode: string,
    messageId: string | null,
    price?: { amount: string; currency: string | null },
    outcome: 'ACCEPTED' | 'UNKNOWN' | 'REJECTED' = 'ACCEPTED',
  ) =>
    prisma.messageDeliveryAttempt.create({
      data: {
        referenceId: randomUUID(),
        channel: 'SMS',
        providerCode,
        adapter: 'twilio',
        outcome,
        latencyMs: 1,
        providerMessageHash: messageId ? messageRef(messageId) : null,
        priceAmount: price?.amount ?? null,
        priceCurrency: price?.currency ?? null,
      },
    });

  const twilioBody = (sid: string, status: string) => ({
    MessageSid: sid,
    MessageStatus: status,
    To: PHONE,
  });
  const twilioSignature = (providerId: string, body: Record<string, string>, token: string) => {
    const data = Object.keys(body)
      .sort()
      .map((key) => key + body[key])
      .join('');
    return hmac('sha1', token, `${BASE}${PATH}/${providerId}${data}`, 'base64');
  };
  const twilio = (sid: string, status: string, account: 'twilio' | 'other' = 'twilio') => {
    const id = ids[account] as string;
    const body = twilioBody(sid, status);
    const token = account === 'twilio' ? 'token-one' : 'token-two';
    return http()
      .post(`${PATH}/${id}`)
      .set('x-twilio-signature', twilioSignature(id, body, token))
      .type('form')
      .send(body);
  };

  const receipt = (providerCode: string, messageId: string) =>
    prisma.messageDeliveryReceipt.findUnique({
      where: {
        providerCode_providerMessageHash: {
          providerCode,
          providerMessageHash: messageRef(messageId),
        },
      },
    });

  const overview = async (code: string) => {
    const res = await http().get(ADMIN).set(admin).expect(200);
    const providers = res.body.data.providers as Array<{
      code: string;
      receiptUrl: string | null;
      health: Record<string, unknown>;
      cost: { amounts: object[]; unpriced: number };
    }>;
    return providers.find((p) => p.code === code)!;
  };

  it('shows each account its own receipt URL, under the configured address', async () => {
    expect((await overview(codes.twilio)).receiptUrl).toBe(`${BASE}${PATH}/${ids.twilio}`);
  });

  it('records a signed status and counts it apart from acceptance', async () => {
    await attempt(codes.twilio, 'SM-ok');
    expect((await overview(codes.twilio)).health).toMatchObject({
      accepted: 1,
      delivered: 0,
      noReceipt: 1,
    });
    const res = await twilio('SM-ok', 'delivered').expect(200);
    expect(res.text).toBe('');
    expect((await overview(codes.twilio)).health).toMatchObject({
      accepted: 1,
      delivered: 1,
      noReceipt: 0,
      deliveryFailed: 0,
    });
    const row = await receipt(codes.twilio, 'SM-ok');
    const kept = JSON.stringify(row);
    expect(row?.state).toBe('DELIVERED');
    expect(kept).not.toContain('771234567');
    expect(kept).not.toContain('SM-ok');
  });

  it('refuses every unverifiable request alike and stores nothing', async () => {
    const dev = await addProvider(`dev-${run}`, 'dev');
    const body = twilioBody('SM-forged', 'delivered');
    const signed = twilioSignature(ids.twilio as string, body, 'token-one');
    const post = (path: string, signature: string | undefined, sent: object = body) => {
      const req = http().post(`${PATH}/${path}`).type('form');
      return (signature ? req.set('x-twilio-signature', signature) : req).send(sent);
    };
    const refused = await Promise.all([
      post(ids.twilio as string, undefined),
      post(ids.twilio as string, 'wrong'),
      post(ids.twilio as string, signed, { ...body, MessageStatus: 'failed' }),
      post(ids.other as string, signed),
      post(ids.vonage as string, signed),
      post(dev, signed),
      post(randomUUID(), signed),
      post('not-a-uuid', signed),
    ]);
    for (const res of refused) {
      expect(res.status).toBe(401);
      expect(res.body.error).toEqual(refused[0]?.body.error);
    }
    expect(await receipt(codes.twilio, 'SM-forged')).toBeNull();
    expect(await receipt(codes.other, 'SM-forged')).toBeNull();
  });

  it('refuses a body over the limit', async () => {
    await http()
      .post(`${PATH}/${ids.twilio}`)
      .type('form')
      .send(`a=${'x'.repeat(300_000)}`)
      .expect(413);
  });

  it('keeps one row per message, and a final state whatever arrives later', async () => {
    await twilio('SM-order', 'sent').expect(200);
    expect((await receipt(codes.twilio, 'SM-order'))?.state).toBe('ACCEPTED');
    await twilio('SM-order', 'something-new').expect(200);
    expect((await receipt(codes.twilio, 'SM-order'))?.state).toBe('ACCEPTED');
    await twilio('SM-order', 'delivered').expect(200);
    const first = await receipt(codes.twilio, 'SM-order');
    for (const status of ['delivered', 'sent', 'queued', 'failed']) {
      await twilio('SM-order', status).expect(200);
    }
    expect(await receipt(codes.twilio, 'SM-order')).toEqual(first);
    const key = { providerMessageHash: messageRef('SM-order') };
    await expect(
      prisma.messageDeliveryReceipt.updateMany({ where: key, data: { state: 'FAILED' } }),
    ).rejects.toThrow(/final delivery state/);
    await expect(prisma.messageDeliveryReceipt.deleteMany({ where: key })).rejects.toThrow(
      /permission denied/i,
    );
  });

  it('takes concurrent and duplicate deliveries without error', async () => {
    const statuses = ['sent', 'queued', 'delivered', 'sent', 'delivered', 'queued'];
    const results = await Promise.all(
      [...statuses, ...statuses].map((status) => twilio('SM-race', status)),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect((await receipt(codes.twilio, 'SM-race'))?.state).toBe('DELIVERED');
  });

  it('keeps accounts apart, even for the same message id', async () => {
    await twilio('SM-same', 'delivered').expect(200);
    await twilio('SM-same', 'failed', 'other').expect(200);
    expect((await receipt(codes.twilio, 'SM-same'))?.state).toBe('DELIVERED');
    expect((await receipt(codes.other, 'SM-same'))?.state).toBe('FAILED');
  });

  it('never touches a challenge or queues anything', async () => {
    const count = async () => [
      await prisma.outboxMessage.count(),
      await prisma.verificationChallenge.count(),
      await prisma.messageDeliveryAttempt.count(),
    ];
    const before = await count();
    await twilio('SM-quiet', 'undelivered').expect(200);
    expect(await count()).toEqual(before);
  });

  it('sums reported prices per provider and currency, and counts the unknown ones', async () => {
    const code = codes.vonage;
    await attempt(code, 'V1', { amount: '0.1', currency: null });
    await attempt(code, 'V2', { amount: '0.2', currency: null });
    await attempt(code, null, { amount: '5', currency: 'USD' });
    await attempt(code, null, { amount: '7.50', currency: 'YER' });
    await attempt(code, 'V3');
    await attempt(code, null, undefined, 'UNKNOWN');
    await attempt(code, null, undefined, 'REJECTED');
    await attempt(code, 'V4');

    const values = {
      'api-key': 'k',
      messageId: 'V4',
      msisdn: PHONE.slice(1),
      status: 'delivered',
      price: '0.03330000',
      timestamp: String(Math.floor(Date.now() / 1000)),
      nonce: run,
    };
    const sig = vonageSignature(new Map(Object.entries(values)), 'vonage-secret', 'sha256');
    const send = () =>
      http()
        .post(`${PATH}/${ids.vonage}`)
        .send({ ...values, sig });
    await send().expect(200);
    await send().expect(200);

    const { cost, health } = await overview(code);
    expect(cost.unpriced).toBe(2);
    expect(cost.amounts).toEqual(
      expect.arrayContaining([
        { currency: 'USD', amount: '5', messages: 1 },
        { currency: 'YER', amount: '7.50', messages: 1 },
        { currency: null, amount: '0.33330000', messages: 3 },
      ]),
    );
    expect(cost.amounts).toHaveLength(3);
    expect(health).toMatchObject({ delivered: 1, accepted: 6 });
    expect(JSON.stringify(await receipt(code, 'V4'))).not.toContain('771234567');
    await expect(attempt(code, null, { amount: '1e3', currency: null })).rejects.toThrow(
      /message_delivery_attempts_price_check/,
    );
  });

  it('answers Meta’s check and reads its signed statuses', async () => {
    const check = (token: string) =>
      http()
        .get(`${PATH}/${ids.wa}`)
        .query({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '987' });
    expect((await check('verify-me').expect(200)).text).toBe('987');
    await check('guess').expect(401);
    await http().get(`${PATH}/${ids.twilio}`).expect(401);

    const wamid = 'wamid.HBgMOTY3NzcxMjM0NTY3';
    await attempt(codes.wa, wamid);
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: '1065' },
                statuses: [{ id: wamid, status: 'failed', recipient_id: PHONE.slice(1) }],
              },
            },
          ],
        },
      ],
    });
    const post = (signature: string) =>
      http()
        .post(`${PATH}/${ids.wa}`)
        .set('x-hub-signature-256', signature)
        .type('json')
        .send(body);
    await post(`sha256=${hmac('sha256', 'other', body, 'hex')}`).expect(401);
    await post(`sha256=${hmac('sha256', 'app-secret', body, 'hex')}`).expect(200);
    expect((await overview(codes.wa)).health).toMatchObject({ deliveryFailed: 1 });
    const kept = JSON.stringify([
      await receipt(codes.wa, wamid),
      await prisma.messageDeliveryAttempt.findMany({ where: { providerCode: codes.wa } }),
    ]);
    expect(kept).not.toContain(wamid);
    expect(kept).not.toContain('771234567');
  });

  it('puts a WhatsApp account in phone chains only', async () => {
    const put = (channel: string, providerIds = [ids.wa]) =>
      http().put(`${ADMIN}/routes`).set(admin).send({ channel, country: null, providerIds });
    await put('EMAIL').expect(400);
    // After an SMS provider (D-065).
    await put('SMS', [ids.twilio, ids.wa]).expect(200);
    await http()
      .put(`${ADMIN}/routes`)
      .set(admin)
      .send({ channel: 'SMS', country: null, providerIds: [] })
      .expect(200);
  });
});
