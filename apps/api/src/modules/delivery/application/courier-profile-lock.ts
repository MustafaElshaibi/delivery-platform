import type { TransactionClient } from '../../../platform/database/prisma.service.js';

/**
 * Serializes changes to one account's courier profile (application, nomination, end of
 * employment), including creating it. Held to the end of the transaction. The row is also locked
 * so it serializes with dispatch and Operations decisions, which lock the row.
 */
export async function lockCourierProfile(tx: TransactionClient, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`courier-profile:${userId}`}))`;
  await tx.$queryRaw`SELECT user_id FROM courier_profiles WHERE user_id = ${userId}::uuid FOR UPDATE`;
}
