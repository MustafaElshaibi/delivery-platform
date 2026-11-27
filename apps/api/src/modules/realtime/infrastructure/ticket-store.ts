import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { RedisService } from '../../../platform/redis/redis.service.js';

/** How long a connection ticket can be redeemed (TR-A20). */
export const TICKET_TTL_SECONDS = 30;

export interface TicketOwner {
  userId: string;
  sessionId: string;
}

/**
 * One-time tickets for browser sockets (TR-A20): the web BFF holds the tokens server-side, asks
 * for a ticket, and hands only the ticket to the browser. Stored hashed in Redis for 30 s and
 * deleted on first use (GETDEL), so a leaked ticket is worthless after one connection.
 */
@Injectable()
export class TicketStore {
  constructor(private readonly redis: RedisService) {}

  async issue(owner: TicketOwner): Promise<string> {
    const ticket = randomBytes(32).toString('base64url');
    await this.redis.ping();
    await this.redis.client.set(key(ticket), JSON.stringify(owner), 'EX', TICKET_TTL_SECONDS);
    return ticket;
  }

  /** The ticket's owner, once; null when unknown, expired or already used. */
  async redeem(ticket: string): Promise<TicketOwner | null> {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(ticket)) return null;
    await this.redis.ping();
    const raw = await this.redis.client.getdel(key(ticket));
    if (!raw) return null;
    const owner = JSON.parse(raw) as Partial<TicketOwner>;
    return typeof owner.userId === 'string' && typeof owner.sessionId === 'string'
      ? { userId: owner.userId, sessionId: owner.sessionId }
      : null;
  }
}

const key = (ticket: string) => `rt:ticket:${createHash('sha256').update(ticket).digest('hex')}`;
