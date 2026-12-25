import {
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { PinoLogger } from 'nestjs-pino';
import type { Server, Socket } from 'socket.io';
import { mayUseClient, type Principal, PrincipalResolver } from '../../identity/identity.public.js';
import { MembershipAccess } from '../../merchants/merchants.public.js';
import { SecurityEventLog } from '../../../platform/observability/security-events.js';
import { withSpan } from '../../../platform/observability/tracing.js';
import { rooms } from '../domain/routing.js';
import { TicketStore } from '../infrastructure/ticket-store.js';

/** At most this many sockets per account (plan §12.4). */
export const MAX_SOCKETS_PER_USER = 5;

/**
 * How often a connected socket is checked again (session, account, roles, memberships). The bound
 * for anything taken away that no event announces.
 */
export const SESSION_RECHECK_MS = 5 * 60_000;

interface SocketData {
  principal: Principal;
  recheck?: NodeJS.Timeout;
}

/**
 * Whether the session may hold a socket: MFA is satisfied and the account still has a role that the
 * session's application serves (a revoked role does not end the session).
 */
function mayListen(principal: Principal): boolean {
  return principal.mfa === 'SATISFIED' && mayUseClient(principal.clientType, principal.roles);
}

/** What proved the connection, as `authenticate` reads it. */
const factorOf = (socket: Socket) =>
  typeof (socket.handshake.auth as Record<string, unknown>)['token'] === 'string'
    ? 'access_token'
    : 'socket_ticket';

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
 * - **Access is checked again** every 5 minutes: a refused session or account disconnects and the
 *   store rooms follow the memberships. Revocation and suspension disconnect at once through the
 *   worker (outbox → Redis emitter → this server's adapter).
 */
@WebSocketGateway()
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server!: Server;

  constructor(
    private readonly principals: PrincipalResolver,
    private readonly tickets: TicketStore,
    private readonly memberships: MembershipAccess,
    private readonly logger: PinoLogger,
  ) {}

  private readonly securityEvents = new SecurityEventLog();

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
    if (!principal || !mayListen(principal)) {
      this.logRefusal(401, 'UNAUTHENTICATED', principal);
      return refused('UNAUTHENTICATED');
    }
    const existing = await this.server.in(rooms.user(principal.userId)).fetchSockets();
    if (existing.length >= MAX_SOCKETS_PER_USER) {
      this.logRefusal(429, 'TOO_MANY_CONNECTIONS', principal);
      return refused('TOO_MANY_CONNECTIONS');
    }
    (socket.data as SocketData).principal = principal;
    const { userId, sessionId } = principal;
    this.logger.info(
      { securityEvent: 'authentication', factor: factorOf(socket), userId, sessionId },
      'Socket connected',
    );
    return null;
  }

  async handleConnection(socket: Socket): Promise<void> {
    const data = socket.data as SocketData;
    const principal = data.principal;
    try {
      const joined = [
        rooms.user(principal.userId),
        rooms.session(principal.sessionId),
        ...(await this.storeRooms(principal)),
      ];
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

  private logRefusal(status: number, code: string, principal: Principal | null): void {
    const line = this.securityEvents.record(status === 429 ? 'limit_reached' : 'access_refused', {
      status,
      code,
      method: 'WS',
      route: 'socket.io',
      userId: principal?.userId,
      sessionId: principal?.sessionId,
    });
    if (line) this.logger.warn(line, 'Socket refused');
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
    // A database hiccup (undefined) keeps the socket and its rooms; a refusal ends it.
    if (still === undefined) return;
    if (still === null || !mayListen(still)) {
      socket.disconnect(true);
      return;
    }
    await this.syncStoreRooms(socket, still).catch(() => undefined);
  }

  /** The store rooms of a merchant portal session, from the current memberships. */
  private async storeRooms(principal: Principal): Promise<string[]> {
    if (principal.clientType !== 'MERCHANT_WEB') return [];
    return (await this.memberships.storeIdsFor(principal)).map(rooms.store);
  }

  /** Leaves the stores no longer in scope (and joins new ones). */
  private async syncStoreRooms(socket: Socket, principal: Principal): Promise<void> {
    const wanted = await this.storeRooms(principal);
    if (!socket.connected) return;
    for (const room of socket.rooms) {
      if (room.startsWith(rooms.store('')) && !wanted.includes(room)) await socket.leave(room);
    }
    await socket.join(wanted);
  }
}
