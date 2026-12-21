import { QueueBase, RedisConnection } from 'bullmq';

/**
 * Makes shutting down while BullMQ is still connecting quiet (BullMQ 5.81 defect).
 *
 * `close()` disconnects and removes every listener, but the connection's initialisation can still
 * continue: the ready reply already on the wire arrives, BullMQ sends its `INFO` on the dying
 * socket, and the rejection ("Connection is closed") is emitted as an `error` event. With no
 * listener left, `emit` throws inside BullMQ's own promise chain, which is an unhandled rejection:
 * the process exits with a failure instead of shutting down cleanly, and a test run fails.
 *
 * The same late rejection also reaches the queue or worker object (from a worker's main loop),
 * which then prints it with `console.error`.
 *
 * Only that case is dropped: an `error` of an object this process is closing, which nothing listens
 * to any more. Errors of live connections are reported as before. Imported for its side effect by
 * `redis-options.ts`, which every BullMQ connection is built from.
 * Regression test: test/integration/bullmq-shutdown.int-spec.ts.
 */
type Emit = (this: Closable, event: string | symbol, ...args: unknown[]) => boolean;

interface Closable {
  closing?: unknown;
  listenerCount(event: string): number;
}

function quietAfterClose(prototype: object): void {
  const target = prototype as { emit: Emit };
  const emit = target.emit;
  target.emit = function (event, ...args) {
    if (event === 'error' && this.closing && this.listenerCount('error') === 0) return false;
    return emit.call(this, event, ...args);
  };
}

quietAfterClose(RedisConnection.prototype);
quietAfterClose(QueueBase.prototype);
