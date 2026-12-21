import { Worker } from 'bullmq';
import { parseEnv } from '../../src/config/env.js';
import { redisOptionsFromUrl } from '../../src/platform/redis/redis-options.js';

const QUEUE = 'shutdown-probe';
/** The race needs one connection to be mid-handshake; most attempts hit it, twenty always do. */
const ATTEMPTS = 20;
const env = parseEnv(process.env);

interface Probed {
  _client: { status: string; once(event: 'ready', listener: () => void): void };
  emit(event: string, ...args: unknown[]): boolean;
}

/** Records what a BullMQ connection reports, and what reporting it throws. */
function watch(connection: unknown, reported: string[], thrown: unknown[]): Probed {
  const probed = connection as Probed;
  const emit = probed.emit.bind(probed);
  probed.emit = (event, ...args) => {
    if (event === 'error') reported.push((args[0] as Error).message);
    try {
      return emit(event, ...args);
    } catch (error) {
      // Inside BullMQ's promise chain this is an unhandled rejection: the process would exit.
      thrown.push(error);
      throw error;
    }
  };
  return probed;
}

describe('BullMQ shutdown while still connecting', () => {
  it('closes a worker quietly while one of its connections is mid-handshake', async () => {
    const connection = { ...redisOptionsFromUrl(env.REDIS_URL), maxRetriesPerRequest: null };
    const reported: string[] = [];
    const thrown: unknown[] = [];
    const printed: unknown[] = [];
    const consoleError = console.error;
    console.error = (...args: unknown[]) => void printed.push(args);

    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      // The stalled-job checker is left out: closed during its first check, BullMQ keeps a 30 s
      // timer, which only delays the exit of this test.
      const worker = new Worker(QUEUE, async () => {}, { connection, skipStalledCheck: true });
      const main = watch(worker['connection'], reported, thrown);
      watch(
        (worker as unknown as { blockingConnection: unknown }).blockingConnection,
        reported,
        thrown,
      );
      const client = main._client;
      if (client.status !== 'ready') await new Promise<void>((done) => client.once('ready', done));
      await worker.close();
    }
    // Lets the rejected commands of the closed connections reach their handlers.
    await new Promise((done) => setTimeout(done, 300));
    console.error = consoleError;

    expect(reported).toContain('Connection is closed.'); // the race really happened
    expect(thrown).toEqual([]);
    expect(printed).toEqual([]);
  });
});
