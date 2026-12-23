import type { INestApplication } from '@nestjs/common';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../../src/platform/storage/object-storage.js';
import { setupStorage } from '../../src/platform/storage/storage-setup.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { fileBytesRemoval, fileRemovalEvents } from '../helpers/file-removal.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

/** A real 1×1 PNG. */
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
);

/**
 * Deleting a file (ADR-0022): the request records it and an event; the worker removes the bytes,
 * retrying until the store accepts it. Real PostgreSQL and SeaweedFS.
 */
describe('Removing the bytes of deleted files (real API + PostgreSQL + storage)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let storage: ObjectStorage;
  let world: ReturnType<typeof marketplace>;
  let owner: Auth;
  const http = () => world.http();

  /** A READY logo and where its bytes are. */
  async function logo() {
    const ticket = (
      await http()
        .post('/api/v1/files/uploads')
        .set(owner)
        .send({ purpose: 'STORE_LOGO', contentType: 'image/png', sizeBytes: PNG.byteLength })
        .expect(201)
    ).body.data as { fileId: string; uploadUrl: string; headers: Record<string, string> };
    await fetch(ticket.uploadUrl, { method: 'PUT', body: PNG, headers: ticket.headers });
    await http().post(`/api/v1/files/${ticket.fileId}/complete`).set(owner).send({}).expect(200);
    const row = await prisma.storedFile.findUniqueOrThrow({ where: { id: ticket.fileId } });
    return { id: ticket.fileId, key: row.objectKey };
  }
  const stored = async (key: string) => (await storage.head('public', key)) !== null;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    storage = app.get<ObjectStorage>(OBJECT_STORAGE);
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    await setupStorage(app.get<AppEnv>(APP_ENV));
    world = marketplace(app);
    const ops = await world.staff('OPS_ADMIN');
    owner = (await world.merchantWithStore(ops, await world.geography(ops))).owner;
  });

  afterAll(async () => {
    await app.close();
  });

  it('the request answers without the store; the event carries the file id only', async () => {
    const file = await logo();
    const original = storage.delete.bind(storage);
    storage.delete = () => Promise.reject(new Error('storage down'));
    try {
      await http().delete(`/api/v1/files/${file.id}`).set(owner).expect(200);
    } finally {
      storage.delete = original;
    }
    expect(await stored(file.key)).toBe(true); // the worker's work
    const events = await fileRemovalEvents(app, file.id);
    expect(events.map((e) => e.payload)).toEqual([{ fileId: file.id }]);
  });

  it('a storage error fails the job and the retry removes the bytes; twice is harmless', async () => {
    const file = await logo();
    await http().delete(`/api/v1/files/${file.id}`).set(owner).expect(200);
    const [event] = await fileRemovalEvents(app, file.id);
    let failures = 1;
    const flaky = fileBytesRemoval(app, {
      ...storage,
      delete: async (kind, key) => {
        if (failures-- > 0) throw new Error('storage down');
        await storage.delete(kind, key);
      },
    } as ObjectStorage);
    await expect(flaky.handle(event!)).rejects.toThrow('storage down');
    expect(await stored(file.key)).toBe(true);
    await flaky.handle(event!);
    expect(await stored(file.key)).toBe(false);
    await expect(flaky.handle(event!)).resolves.toBeUndefined(); // already gone
  });

  it('never removes a file that is not DELETED', async () => {
    const file = await logo();
    await fileBytesRemoval(app).handle({
      messageId: '0190f0e2-1111-7000-8000-000000000001',
      eventType: 'files.file_deleted',
      aggregateType: 'stored_file',
      aggregateId: file.id,
      aggregateVersion: null,
      payload: { fileId: file.id },
      headers: {},
      occurredAt: new Date().toISOString(),
    });
    expect(await stored(file.key)).toBe(true);
  });
});
