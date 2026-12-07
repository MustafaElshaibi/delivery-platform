import {
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { type Principal, PrincipalResolver } from '../../identity/identity.public.js';
import { MembershipAccess } from '../../merchants/merchants.public.js';
import { withSpan } from '../../../platform/observability/tracing.js';
import { rooms } from '../domain/routing.js';
import { TicketStore } from '../infrastructure/ticket-store.js';

/** At most this many sockets per account (plan §12.4). */
export const MAX_SOCKETS_PER_USER = 5;

/** How often a connected socket's session is checked again (revocation, suspension, expiry). */
export const SESSION_RECHECK_MS = 5 * 60_000;

interface SocketData {
  principal: Principal;
  recheck?: NodeJS.Timeout;
}

/** A refused connection: the client receives `connect_error` with this message and data. */
function refused(code: string): Error & { data: { code: string } } {
  return Object.assign(new Error(code), { data: { code } });
}

/**
 * Realtime gateway (T-RT-001, docs/realtime-events.md). A notification channel only: clients
 * send nothing the server acts on, and all state stays in PostgreSQL behind REST.
 *
 * - **Authentication** before the connection is accepted: `auth.token` (mobile access token) or
 *   `auth.ticket` (web, one-time), never the query string. MFA must be satisfied. A refused
 *   client gets `connect_error` with `UNAUTHENTICATED` or `TOO_MANY_CONNECTIONS`.
 * - **Rooms are assigned by the server only:** the account, the session (so a revoked session can
 *   be disconnected), and, for merchant portal sessions, each store of the account's memberships.
 * - **Sessions are checked again** every 5 minutes; revocation and suspension disconnect at once
 *   through the worker (outbox → Redis emitter → this server's adapter).
 */
@WebSocketGateway()
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server!: Server;

  constructor(
    private readonly principals: PrincipalResolver,
    private readonly tickets: TicketStore,
    private readonly memberships: MembershipAccess,
  ) {}

  afterInit(server: Server): void {
    server.use((socket, next) => {
      withSpan('socket.io admit', {}, () => this.admit(socket)).then(
        (error) => next(error ?? undefined),
        () => next(refused('UNAVAILABLE')),
      );
    });
  }

  /** Authenticates and applies the connection limit; returns the refusal, or null to admit. */
  private async admit(socket: Socket): Promise<Error | null> {
    const principal = await this.authenticate(socket);
    if (!principal || principal.mfa !== 'SATISFIED') return refused('UNAUTHENTICATED');
    const existing = await this.server.in(rooms.user(principal.userId)).fetchSockets();
    if (existing.length >= MAX_SOCKETS_PER_USER) return refused('TOO_MANY_CONNECTIONS');
    (socket.data as SocketData).principal = principal;
    return null;
  }

  async handleConnection(socket: Socket): Promise<void> {
    const data = socket.data as SocketData;
    const principal = data.principal;
    try {
      const joined = [rooms.user(principal.userId), rooms.session(principal.sessionId)];
      if (principal.clientType === 'MERCHANT_WEB') {
        const stores = await this.memberships.storeIdsFor(principal.userId);
        joined.push(...stores.map(rooms.store));
      }
      await socket.join(joined);
      data.recheck = setInterval(() => void this.recheck(socket), SESSION_RECHECK_MS);
      data.recheck.unref();
      socket.emit('ready', { rooms: joined.length });
    } catch {
      socket.disconnect(true);
    }
  }

  handleDisconnect(socket: Socket): void {
    const data = socket.data as Partial<SocketData>;
    if (data.recheck) clearInterval(data.recheck);
  }

  private async authenticate(socket: Socket): Promise<Principal | null> {
    const auth = (socket.handshake.auth ?? {}) as Record<string, unknown>;
    const token = auth['token'];
    if (typeof token === 'string' && token.length < 4096) {
      return this.principals.fromAccessToken(token);
    }
    const ticket = auth['ticket'];
    if (typeof ticket === 'string') {
      const owner = await this.tickets.redeem(ticket);
      return owner ? this.principals.fromSession(owner.userId, owner.sessionId) : null;
    }
    return null;
  }

  private async recheck(socket: Socket): Promise<void> {
    const { principal } = socket.data as SocketData;
    const still = await this.principals
      .fromSession(principal.userId, principal.sessionId)
      .catch(() => undefined);
    // A database hiccup (undefined) keeps the socket; a refused session (null) ends it.
    if (still === null) socket.disconnect(true);
  }
}
