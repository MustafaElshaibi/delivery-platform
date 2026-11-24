import type pg from 'pg';

export default async function globalTeardown(): Promise<void> {
  const holder = globalThis as { __dpIntegrationLock?: pg.Client };
  await holder.__dpIntegrationLock?.end(); // closing the session releases the advisory lock
  holder.__dpIntegrationLock = undefined;
}
