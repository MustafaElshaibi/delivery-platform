import type { INestApplication } from '@nestjs/common';
import { ordering } from '../helpers/ordering.js';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomInt, randomUUID } from 'node:crypto';
import type { PinoLogger } from 'nestjs-pino';
import pg from 'pg';
import request from 'supertest';
import { parseEnv } from '../../src/config/env.js';
import { MessageRouter } from '../../src/modules/communications/application/message-router.js';
import type {
  OutboundCode,
  ProviderAdapter,
} from '../../src/modules/communications/domain/delivery.js';
import { SmtpAdapter } from '../../src/modules/communications/infrastructure/smtp.adapter.js';
import { MarketQueries } from '../../src/modules/geo/geo.public.js';
import { PolicyResolver } from '../../src/modules/configuration/configuration.public.js';
import { TemplateResolver } from '../../src/modules/notifications/notifications.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { WorkerModule } from '../../src/worker.module.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';
import { SmtpCapture } from '../helpers/smtp-capture.js';

const PATH = '/api/v1/admin/notification-templates';

interface Version {
  version: number;
  status: string;
  title: string | null;
  body: string;
  sourceVersion: number | null;
}
interface Template {
  id: string;
  key: string;
  versions: Version[];
}

/** T-NOTIFY-002: versioned templates, publishing rules, immutability and the sender wiring. */
describe('Notification templates (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let prisma: PrismaService;
  let admin: Auth;
  let ops: Auth;
  let support: Auth;
  const http = () => request(app.getHttpServer());

  const draft = (auth: Auth, body: object) => http().put(`${PATH}/draft`).set(auth).send(body);
  const otp = (body: string, extra: object = {}) => ({
    key: 'auth.otp',
    channel: 'SMS',
    locale: 'ar',
    scope: 'GLOBAL',
    body,
    ...extra,
  });
  const act = (auth: Auth, id: string, version: number, verb: string) =>
    http().post(`${PATH}/${id}/versions/${version.toString()}/${verb}`).set(auth);
  const publishNew = async (body: object) => {
    const saved = await draft(admin, body).expect(200);
    const t = saved.body.data as Template;
    const v = (t.versions.find((x) => x.status === 'DRAFT') as Version).version;
    await act(admin, t.id, v, 'publish').expect(200);
    return { id: t.id, version: v };
  };
  const statuses = async (id: string) =>
    (
      await prisma.notificationTemplateVersion.findMany({
        where: { templateId: id },
        orderBy: { version: 'asc' },
      })
    ).map((v) => `${v.version.toString()}:${v.status}`);

  // Templates are never deleted through the application (that is the point), so the suite
  // starts every test from empty tables as the table owner. Other suites then see no template.
  const reset = async () => {
    const owner = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
    await owner.connect();
    try {
      await owner.query('TRUNCATE "notification_template_versions", "notification_templates"');
    } finally {
      await owner.end();
    }
  };
  beforeEach(reset);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const world = marketplace(app);
    admin = await world.superAdmin();
    ops = await world.staff('OPS_ADMIN');
    support = await world.staff('SUPPORT');
    worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  });
  afterAll(async () => {
    await reset();
    await worker.close();
    await app.close();
  });

  describe('permissions', () => {
    it('is closed to anonymous callers and to roles without the permissions', async () => {
      await http().get(PATH).expect(401);
      await http().get(`${PATH}/catalog`).set(support).expect(403);
      await http().get(`${PATH}/catalog`).set(ops).expect(200);
      await draft(support, otp('{{code}}')).expect(403);
    });

    it('lets operations draft but only a super administrator publish (403 otherwise)', async () => {
      const saved = await draft(ops, otp('رمز {{code}}', { locale: 'ar' })).expect(200);
      const t = saved.body.data as Template;
      await act(ops, t.id, 1, 'publish').expect(403);
      await act(ops, t.id, 1, 'archive').expect(403);
      await act(ops, t.id, 1, 'rollback').expect(403);
      await act(support, t.id, 1, 'publish').expect(403);
    });

    it('needs a recent proof of identity to publish, roll back and archive', async () => {
      const stale = await marketplace(app).staff('SUPER_ADMIN');
      const me = await http().get('/api/v1/me').set(stale).expect(200);
      await prisma.userSession.updateMany({
        where: { userId: me.body.data.id as string },
        data: { recentAuthAt: new Date(Date.now() - 24 * 3600_000) },
      });
      const saved = await draft(stale, otp('step-up {{code}}', { locale: 'en' })).expect(200);
      const t = saved.body.data as Template;
      for (const verb of ['publish', 'archive', 'rollback']) {
        const res = await act(stale, t.id, 1, verb).expect(403);
        expect(res.body.error.code).toBe('RECENT_AUTH_REQUIRED');
      }
      expect(await statuses(t.id)).toEqual(['1:DRAFT']);
    });
  });

  describe('drafts', () => {
    it('lists keys with their variables and sensitivity, and built-in text', async () => {
      const res = await http().get(`${PATH}/catalog`).set(admin).expect(200);
      const otpKey = (
        res.body.data.keys as Array<{
          key: string;
          variables: Array<{ name: string; sensitive: boolean }>;
          builtIn: unknown[];
        }>
      ).find((k) => k.key === 'auth.otp');
      expect(otpKey?.variables).toContainEqual(
        expect.objectContaining({ name: 'code', sensitive: true }),
      );
      expect(otpKey?.builtIn.length).toBeGreaterThan(0);
    });

    it('refuses unknown variables, prototype names, block syntax and unknown keys or channels', async () => {
      const refused = async (body: object, status = 400) => {
        const res = await draft(admin, body).expect(status);
        return res.body.error as { code: string; details: Array<{ issue: string }> };
      };
      const text = (b: string) => otp(`${b} {{code}}`);
      expect((await refused(text('{{nope}}'))).details.map((d) => d.issue)).toContain(
        'UNKNOWN_VARIABLE:nope',
      );
      expect((await refused(text('{{constructor}}'))).details.map((d) => d.issue)).toContain(
        'UNKNOWN_VARIABLE:constructor',
      );
      expect((await refused(text('{{__proto__}}'))).details.map((d) => d.issue)).toContain(
        'UNKNOWN_VARIABLE:__proto__',
      );
      expect((await refused(text('{{#each x}}a{{/each}}'))).details.map((d) => d.issue)).toContain(
        'SYNTAX',
      );
      expect((await refused(otp('no code here'))).details.map((d) => d.issue)).toContain(
        'MISSING_REQUIRED_VARIABLE:code',
      );
      expect(
        (await refused(otp('{{code}}', { title: 'not for sms' }))).details.map((d) => d.issue),
      ).toContain('TITLE_NOT_ALLOWED');
      expect(
        (await refused(otp('x'.repeat(321) + '{{code}}'))).details.map((d) => d.issue),
      ).toContain('TOO_LONG:320');
      expect((await refused(otp('{{code}}', { key: 'made.up' }), 400)).code).toBe(
        'TEMPLATE_KEY_UNKNOWN',
      );
      expect((await refused(otp('{{code}}', { channel: 'PUSH' }), 400)).code).toBe(
        'TEMPLATE_CHANNEL_NOT_ALLOWED',
      );
      await refused({ ...otp('{{code}}'), scope: 'COUNTRY' }, 400);
      await refused({ ...otp('{{code}}'), scope: 'MARKET', marketId: randomUUID() }, 404);
      await draft(admin, { ...otp('{{code}}'), bogus: 1 }).expect(400);
    });

    it('keeps sensitive variables off the lock screen at save', async () => {
      // The registry declares no push key with a sensitive variable, so the rule is shown with
      // the code of an SMS key moved to push: refused, one way or another.
      const res = await draft(admin, {
        key: 'order.accepted',
        channel: 'PUSH',
        locale: 'en',
        scope: 'GLOBAL',
        title: 'Order {{code}}',
        body: 'Your code is {{code}}',
      }).expect(400);
      expect(res.body.error.details.length).toBeGreaterThan(0);
      // Allowed variables on push are fine.
      await draft(admin, {
        key: 'order.accepted',
        channel: 'PUSH',
        locale: 'en',
        scope: 'GLOBAL',
        title: 'Accepted',
        body: 'Order {{orderRef}} was accepted',
      }).expect(200);
    });

    it('previews with sample values only and stores nothing', async () => {
      const before = await prisma.notificationTemplate.count();
      const ok = await http()
        .post(`${PATH}/preview`)
        .set(ops)
        .send({ key: 'auth.otp', channel: 'SMS', body: 'Code {{code}}' })
        .expect(200);
      expect(ok.body.data).toMatchObject({ valid: true, body: 'Code 123456' });
      const bad = await http()
        .post(`${PATH}/preview`)
        .set(ops)
        .send({ key: 'auth.otp', channel: 'SMS', body: '{{constructor}} {{code}}' })
        .expect(200);
      expect(bad.body.data.valid).toBe(false);
      expect(await prisma.notificationTemplate.count()).toBe(before);
    });

    it('edits the one draft in place', async () => {
      const slot = otp('first {{code}}', { locale: 'en', scope: 'COUNTRY', country: 'QQ' });
      const one = (await draft(admin, slot).expect(200)).body.data as Template;
      const two = (await draft(admin, { ...slot, body: 'second {{code}}' }).expect(200)).body
        .data as Template;
      expect(two.id).toBe(one.id);
      expect(two.versions).toHaveLength(1);
      expect(two.versions[0]).toMatchObject({
        version: 1,
        status: 'DRAFT',
        body: 'second {{code}}',
      });
    });
  });

  describe('publishing', () => {
    it('publishes, archives the previous version, rolls back by copying, and audits each step', async () => {
      const slot = { locale: 'ar', scope: 'COUNTRY', country: 'YE' };
      const { id } = await publishNew(otp('v1 {{code}}', slot));
      await publishNew(otp('v2 {{code}}', slot));
      expect(await statuses(id)).toEqual(['1:ARCHIVED', '2:PUBLISHED']);

      // Publishing a published or archived version is a conflict, not a rewrite.
      expect((await act(admin, id, 2, 'publish').expect(409)).body.error.code).toBe(
        'VERSION_NOT_DRAFT',
      );
      expect((await act(admin, id, 1, 'publish').expect(409)).body.error.code).toBe(
        'VERSION_NOT_DRAFT',
      );
      expect((await act(admin, id, 2, 'rollback').expect(409)).body.error.code).toBe(
        'VERSION_ALREADY_PUBLISHED',
      );
      await act(admin, id, 9, 'publish').expect(404);

      const rolled = await act(admin, id, 1, 'rollback').expect(200);
      const t = rolled.body.data as Template;
      expect(t.versions.map((v) => `${v.version.toString()}:${v.status}`)).toEqual([
        '3:PUBLISHED',
        '2:ARCHIVED',
        '1:ARCHIVED',
      ]);
      expect(t.versions[0]).toMatchObject({ body: 'v1 {{code}}', sourceVersion: 1 });

      await act(admin, id, 3, 'archive').expect(200);
      expect((await act(admin, id, 3, 'archive').expect(409)).body.error.code).toBe(
        'VERSION_ARCHIVED',
      );
      expect(await statuses(id)).toEqual(['1:ARCHIVED', '2:ARCHIVED', '3:ARCHIVED']);

      const audits = await prisma.auditLog.findMany({
        where: { resourceId: id },
        orderBy: { occurredAt: 'asc' },
      });
      expect(audits.map((a) => a.action)).toEqual([
        'notification_template.draft_saved',
        'notification_template.published',
        'notification_template.draft_saved',
        'notification_template.published',
        'notification_template.rolled_back',
        'notification_template.archived',
      ]);
      expect(audits.every((a) => a.actorId !== null)).toBe(true);
      expect(JSON.stringify(audits.map((a) => a.metadata))).not.toContain('{{code}}');
    });

    it('leaves exactly one published version when publishes and rollbacks race', async () => {
      const slot = { locale: 'en', scope: 'COUNTRY', country: 'SA' };
      const { id } = await publishNew(otp('a {{code}}', slot));
      await publishNew(otp('b {{code}}', slot));
      await publishNew(otp('c {{code}}', slot));

      // Many callers publish the same draft at once.
      const saved = (await draft(admin, otp('d {{code}}', slot)).expect(200)).body.data as Template;
      const next = (saved.versions.find((v) => v.status === 'DRAFT') as Version).version;
      const publishes = await Promise.all(
        Array.from({ length: 6 }, () => act(admin, saved.id, next, 'publish')),
      );
      expect(publishes.filter((r) => r.status === 200)).toHaveLength(1);
      expect(publishes.filter((r) => r.status === 409)).toHaveLength(5);
      expect(publishes.some((r) => r.status >= 500)).toBe(false);
      expect(
        await prisma.notificationTemplateVersion.count({
          where: { templateId: id, status: 'PUBLISHED' },
        }),
      ).toBe(1);

      // Several rollbacks to different versions at once: all succeed in turn, one stays live.
      const rollbacks = await Promise.all([1, 2, 3].map((v) => act(admin, id, v, 'rollback')));
      expect(rollbacks.some((r) => r.status >= 500)).toBe(false);
      expect(rollbacks.every((r) => r.status === 200)).toBe(true);
      expect(
        await prisma.notificationTemplateVersion.count({
          where: { templateId: id, status: 'PUBLISHED' },
        }),
      ).toBe(1);
      expect(await prisma.notificationTemplateVersion.count({ where: { templateId: id } })).toBe(7);
    });

    it('creates one slot when drafts of a new slot race', async () => {
      const slot = otp('race {{code}}', { locale: 'en', scope: 'COUNTRY', country: 'OM' });
      const results = await Promise.all(Array.from({ length: 5 }, () => draft(admin, slot)));
      expect(results.some((r) => r.status >= 500)).toBe(false);
      expect(
        await prisma.notificationTemplate.count({ where: { key: 'auth.otp', country: 'OM' } }),
      ).toBe(1);
      expect(
        await prisma.notificationTemplateVersion.count({ where: { template: { country: 'OM' } } }),
      ).toBe(1);
    });
  });

  describe('database guarantees', () => {
    it('refuses to change or delete published and archived content, or to publish twice', async () => {
      const { id } = await publishNew(
        otp('db {{code}}', { locale: 'ar', scope: 'COUNTRY', country: 'KW' }),
      );
      await publishNew(otp('db2 {{code}}', { locale: 'ar', scope: 'COUNTRY', country: 'KW' }));
      const v = (n: number) => ({ templateId: id, version: n });
      await expect(
        prisma.notificationTemplateVersion.update({
          where: { templateId_version: v(2) },
          data: { body: 'x {{code}}' },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.notificationTemplateVersion.update({
          where: { templateId_version: v(1) },
          data: { body: 'x {{code}}' },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.notificationTemplateVersion.update({
          where: { templateId_version: v(1) },
          data: { status: 'PUBLISHED', archivedAt: null, publishedAt: new Date() },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.notificationTemplateVersion.update({
          where: { templateId_version: v(2) },
          data: { status: 'DRAFT' },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.notificationTemplateVersion.delete({ where: { templateId_version: v(1) } }),
      ).rejects.toThrow();
      await expect(prisma.notificationTemplate.delete({ where: { id } })).rejects.toThrow();
      await expect(
        prisma.notificationTemplate.update({ where: { id }, data: { locale: 'en' } }),
      ).rejects.toThrow();
      // The partial unique index is the backstop behind the application's lock.
      await expect(
        prisma.notificationTemplateVersion.create({
          data: {
            templateId: id,
            version: 99,
            status: 'PUBLISHED',
            body: 'two {{code}}',
            publishedAt: new Date(),
          },
        }),
      ).rejects.toThrow();
      // The scope CHECK ties the scope to its id.
      await expect(
        prisma.notificationTemplate.create({
          data: { key: 'auth.otp', channel: 'SMS', locale: 'ar', scope: 'MARKET' },
        }),
      ).rejects.toThrow();
      expect(await statuses(id)).toEqual(['1:ARCHIVED', '2:PUBLISHED']);
    });
  });

  describe('resolution and the senders', () => {
    const resolver = () => worker.get(TemplateResolver, { strict: false });
    const render = (extra: object = {}) =>
      resolver().render({ key: 'auth.otp', channel: 'SMS', values: { code: '654321' }, ...extra });

    it('falls back to null (the built-in text) when nothing is published', async () => {
      expect(await render()).toBeNull();
    });

    it('prefers the requested language, then the market default, ar, en, and the local scope', async () => {
      await publishNew(otp('GLOBAL-AR {{code}}', { locale: 'ar' }));
      await publishNew(otp('GLOBAL-EN {{code}}', { locale: 'en' }));
      await publishNew(otp('YE-AR {{code}}', { locale: 'ar', scope: 'COUNTRY', country: 'YE' }));
      expect((await render())?.body).toBe('GLOBAL-AR 654321');
      expect((await render({ country: 'YE' }))?.body).toBe('YE-AR 654321');
      expect((await render({ requestedLocale: 'en' }))?.body).toBe('GLOBAL-EN 654321');
      expect((await render({ requestedLocale: 'en', country: 'YE' }))?.body).toBe(
        'GLOBAL-EN 654321',
      );
      expect((await render({ requestedLocale: 'fr' }))?.body).toBe('GLOBAL-AR 654321');

      const markets = worker.get(MarketQueries, { strict: false });
      const [market] = await markets.list();
      if (market) {
        const info = await markets.languageOf(market.id);
        await publishNew(
          otp('MARKET {{code}}', {
            locale: (info?.defaultLanguage ?? 'ar') as 'ar',
            scope: 'MARKET',
            marketId: market.id,
          }),
        );
        expect((await render({ marketId: market.id }))?.body).toBe('MARKET 654321');
      }
    });

    it('never renders a template whose values are missing or whose text is unsafe', async () => {
      const { id } = await publishNew(otp('hi {{code}} {{platformName}}'));
      expect(await render()).toBeNull(); // platformName is required and not given
      expect((await render({ values: { code: '1', platformName: 'W' } }))?.body).toBe('hi 1 W');
      // Even a hand-written row that breaks the rules is not rendered (defence in depth).
      await prisma.$executeRaw`UPDATE "notification_template_versions" SET "status" = 'ARCHIVED', "archived_at" = now() WHERE "template_id" = ${id}::uuid AND "status" <> 'ARCHIVED'`;
      const slot = await prisma.notificationTemplate
        .create({
          data: { key: 'order.accepted', channel: 'PUSH', locale: 'ar', scope: 'GLOBAL' },
        })
        .catch(() =>
          prisma.notificationTemplate.findFirstOrThrow({
            where: { key: 'order.accepted', channel: 'PUSH', locale: 'ar', scope: 'GLOBAL' },
          }),
        );
      await prisma.$executeRaw`UPDATE "notification_template_versions" SET "status" = 'ARCHIVED', "archived_at" = now() WHERE "template_id" = ${slot.id}::uuid AND "status" <> 'ARCHIVED'`;
      const version = await prisma.notificationTemplateVersion.create({
        data: {
          templateId: slot.id,
          version: randomInt(100, 1_000_000),
          status: 'PUBLISHED',
          title: '{{constructor}}',
          body: 'x',
          publishedAt: new Date(),
        },
      });
      expect(version.status).toBe('PUBLISHED');
      expect(
        await resolver().render({
          key: 'order.accepted',
          channel: 'PUSH',
          values: { orderRef: 'A' },
        }),
      ).toBeNull();
    });

    it('needs both publication and approval before WhatsApp text is used', async () => {
      const slot = { key: 'auth.otp', channel: 'WHATSAPP', locale: 'ar', scope: 'GLOBAL' };
      const { id } = await publishNew({ ...slot, body: 'wa {{code}}' });
      const wa = () =>
        resolver().render({ key: 'auth.otp', channel: 'WHATSAPP', values: { code: '9' } });
      expect(await wa()).toBeNull();
      const put = (status: string, name?: string) =>
        http()
          .put(`${PATH}/${id}/versions/1/whatsapp-approval`)
          .set(ops)
          .send({ status, providerTemplateName: name });
      await put('APPROVED').expect(400); // the provider's name is needed
      await put('PENDING', 'wassel_otp').expect(200);
      expect(await wa()).toBeNull();
      await put('REJECTED').expect(200);
      expect(await wa()).toBeNull();
      await put('APPROVED').expect(200);
      expect((await wa())?.body).toBe('wa 9');
      // A text of another channel has no approval.
      const sms = await publishNew(otp('s {{code}}', { locale: 'en' }));
      await http()
        .put(`${PATH}/${sms.id}/versions/1/whatsapp-approval`)
        .set(ops)
        .send({ status: 'PENDING', providerTemplateName: 'x' })
        .expect(400);
    });

    it('sends the published SMS text through every provider of the chain, the built-in text otherwise', async () => {
      class Capture implements ProviderAdapter {
        readonly key = 'capture';
        readonly developmentOnly = false;
        readonly channels = ['SMS'] as const;
        readonly texts: Array<string | undefined> = [];
        send(message: OutboundCode) {
          this.texts.push(message.text);
          return Promise.resolve({ outcome: 'ACCEPTED' as const });
        }
      }
      await prisma.messageProvider.deleteMany();
      await prisma.messageProvider.create({
        data: {
          code: 'capture',
          adapter: 'capture',
          enabled: true,
          routes: { create: { channel: 'SMS', country: null, priority: 0 } },
        },
      });
      try {
        const capture = new Capture();
        const router = new MessageRouter(
          prisma,
          { ...parseEnv(process.env), OTP_PROVIDER: 'disabled' } as never,
          [capture],
          { warn: () => undefined } as unknown as PinoLogger,
          new MarketQueries(prisma),
          50,
          resolver(),
          worker.get(PolicyResolver, { strict: false }),
        );
        const message = (): OutboundCode => ({
          referenceId: randomUUID(),
          channel: 'SMS',
          target: '+967771234567',
          purpose: 'VERIFY_PHONE',
          code: '246810',
        });
        expect(await router.send(message())).toBe('SENT');
        await publishNew(
          otp('Your Wassel code {{code}}', { locale: 'ar', scope: 'COUNTRY', country: 'YE' }),
        );
        expect(await router.send(message())).toBe('SENT');
        expect(capture.texts).toEqual([undefined, 'Your Wassel code 246810']);

        // Two markets in one country: each message gets its own market's text.
        const market = async (countryCode: string) =>
          (
            await prisma.market.create({
              data: {
                code: `tpl-${randomUUID().slice(0, 8)}`,
                name: 'Templates',
                currencyCode: 'YER',
                countryCode,
                cashRoundingMinor: 100n,
                status: 'ACTIVE',
              },
            })
          ).id;
        const [north, south, foreign] = [
          await market('YE'),
          await market('YE'),
          await market('SA'),
        ];
        for (const [marketId, name] of [
          [north, 'North'],
          [south, 'South'],
          [foreign, 'Foreign'],
        ] as const) {
          await publishNew(otp(`${name} {{code}}`, { locale: 'ar', scope: 'MARKET', marketId }));
        }
        capture.texts.splice(0);
        for (const marketId of [north, south, foreign, undefined]) {
          await router.send({ ...message(), marketId });
        }
        expect(capture.texts).toEqual([
          'North 246810',
          'South 246810',
          'Your Wassel code 246810',
          'Your Wassel code 246810',
        ]);
      } finally {
        await prisma.messageProvider.deleteMany();
      }
    });
  });

  describe('email and in-app wiring', () => {
    const smtp = new SmtpCapture();
    let port: number;
    beforeAll(async () => {
      port = await smtp.start();
    });
    afterAll(() => smtp.stop());

    it('replaces one language of the bilingual email and keeps the other built-in', async () => {
      const adapter = worker.get(SmtpAdapter, { strict: false });
      const to = `tpl-${randomInt(0, 1e9).toString()}@example.test`;
      const send = () =>
        adapter.send(
          {
            referenceId: randomUUID(),
            channel: 'EMAIL',
            target: to,
            purpose: 'VERIFY_EMAIL',
            code: '135790',
          },
          { host: '127.0.0.1', port: String(port), from: 'noreply@example.test' },
        );
      expect(await send()).toEqual({ outcome: 'ACCEPTED' });
      const builtIn = (await until(() => smtp.to(to)[0]))?.content ?? '';
      expect(builtIn).toContain('Confirm your email');

      await publishNew({
        key: 'account.email_verification',
        channel: 'EMAIL',
        locale: 'en',
        scope: 'GLOBAL',
        title: 'Verify <b> now',
        body: 'Hello <script>alert(1)</script>\nUse {{code}} soon',
      });
      expect(await send()).toEqual({ outcome: 'ACCEPTED' });
      const mail = (await until(() => smtp.to(to)[1]))?.content ?? '';
      expect(mail).toContain('Verify <b> now'); // the subject and text part are plain text
      expect(mail).toContain('Use 135790 soon');
      expect(mail).toContain('&#60;script&#62;alert(1)&#60;/script&#62;'); // the html part is escaped
      expect(mail).not.toContain('<p>Hello <script>');
      expect(mail).toContain('تأكيد بريدك الإلكتروني'); // the Arabic half is still built-in
      expect(mail).not.toContain('Confirm your email');
    });

    it("uses the market's email template only when the message names that market", async () => {
      const adapter = worker.get(SmtpAdapter, { strict: false });
      const to = `tpl-${randomInt(0, 1e9).toString()}@example.test`;
      const { id: marketId } = await prisma.market.create({
        data: {
          code: `tpl-${randomUUID().slice(0, 8)}`,
          name: 'Templates',
          currencyCode: 'YER',
          countryCode: 'YE',
          cashRoundingMinor: 100n,
          status: 'ACTIVE',
        },
      });
      await publishNew({
        key: 'account.email_verification',
        channel: 'EMAIL',
        locale: 'en',
        scope: 'MARKET',
        marketId,
        title: 'Market subject',
        body: 'Market code {{code}}',
      });
      const send = (named?: string) =>
        adapter.send(
          {
            referenceId: randomUUID(),
            channel: 'EMAIL',
            target: to,
            purpose: 'VERIFY_EMAIL',
            code: '975310',
            marketId: named,
          },
          { host: '127.0.0.1', port: String(port), from: 'noreply@example.test' },
        );
      await send(marketId);
      await send();
      const [named, plain] = [
        (await until(() => smtp.to(to)[0]))?.content ?? '',
        (await until(() => smtp.to(to)[1]))?.content ?? '',
      ];
      expect(named).toContain('Market code 975310');
      expect(plain).not.toContain('Market code');
    });

    it('adds the published text to in-app notifications and leaves the rest unchanged', async () => {
      const world = marketplace(app);
      const customer = await world.customer();
      const user = { id: customer.userId };
      const auth = customer.auth;
      // A record as stored before orders had numbers: only the id.
      const orders = ordering(world);
      const priced = await orders.pricedShop(await world.staff('OPS_ADMIN'));
      const { orderId, orderNumber } = await orders.placeOrder(priced.shop, priced.productId, {
        customer,
      });
      await prisma.notification.create({
        data: {
          userId: user.id,
          app: 'CUSTOMER_APP',
          type: 'ORDER_ACCEPTED',
          data: { orderId },
          sourceMessageId: randomUUID(),
        },
      });
      const first = await http().get('/api/v1/me/notifications').set(auth).expect(200);
      expect(first.body.data.items[0].text).toBeUndefined();

      await publishNew({
        key: 'order.accepted',
        channel: 'IN_APP',
        locale: 'en',
        scope: 'GLOBAL',
        title: 'Accepted',
        body: 'Order {{orderRef}} is accepted',
      });
      const second = await http().get('/api/v1/me/notifications').set(auth).expect(200);
      expect(second.body.data.items[0]).toMatchObject({
        type: 'ORDER_ACCEPTED',
        data: { orderId, orderNumber },
      });
      expect(second.body.data.items[0].text.en).toEqual({
        title: 'Accepted',
        body: `Order ${orderNumber} is accepted`,
      });
      // No Arabic template: the Arabic reader falls back to the English text (ar, then en).
      expect(second.body.data.items[0].text.ar.title).toBe('Accepted');
    });
  });

  async function until<T>(read: () => T | undefined): Promise<T> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const value = read();
      if (value !== undefined) return value;
      if (Date.now() > deadline) throw new Error('Timed out');
      await new Promise((r) => setTimeout(r, 50));
    }
  }
});
