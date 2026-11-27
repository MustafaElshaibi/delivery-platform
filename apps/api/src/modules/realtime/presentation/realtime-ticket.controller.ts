import { Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { CurrentPrincipal, type Principal } from '../../identity/identity.public.js';
import { TICKET_TTL_SECONDS, TicketStore } from '../infrastructure/ticket-store.js';
import { REALTIME_PATH } from '../../../platform/realtime/redis-io.adapter.js';

export class RealtimeTicketDto {
  @ApiProperty({ description: 'Pass as `auth.ticket` when connecting; single use' })
  ticket!: string;
  @ApiProperty({ example: TICKET_TTL_SECONDS, description: 'Seconds until it expires' })
  expiresIn!: number;
  @ApiProperty({ example: REALTIME_PATH, description: 'Socket.IO path on the API origin' })
  path!: string;
}

/**
 * Connection tickets for browser sockets (TR-A20). The web BFF calls this with the session it
 * holds server-side and gives the browser only the ticket; mobile apps connect with their access
 * token instead. Any signed-in session may ask: the socket gets only its own rooms.
 */
@ApiTags('realtime')
@ApiErrorResponses(401, 403)
@Controller('realtime')
export class RealtimeTicketController {
  constructor(private readonly tickets: TicketStore) {}

  @Post('tickets')
  @HttpCode(201)
  @ApiOperation({ summary: 'A one-time ticket (30 s) to open a realtime connection' })
  @ApiEnvelopedResponse(RealtimeTicketDto, { status: 201 })
  async issue(@CurrentPrincipal() p: Principal): Promise<RealtimeTicketDto> {
    const ticket = await this.tickets.issue({ userId: p.userId, sessionId: p.sessionId });
    return { ticket, expiresIn: TICKET_TTL_SECONDS, path: REALTIME_PATH };
  }
}
