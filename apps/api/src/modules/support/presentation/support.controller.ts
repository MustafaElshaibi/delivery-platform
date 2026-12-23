import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { type Requester, RequesterTickets } from '../application/requester-tickets.service.js';
import type { RequesterApp } from '../application/support-order-access.js';
import {
  OpenTicketDto,
  OwnTicketDto,
  OwnTicketPageDto,
  OwnTicketsQueryDto,
  ReplyDto,
} from './support.dto.js';

const IDEMPOTENCY = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};

/** `support.own` is granted only to the three requester applications (DC-002). */
const requester = (p: Principal, ctx: RequestContext): Requester => ({
  userId: p.userId,
  mfaVerified: p.mfaVerified,
  stepUpMethod: p.stepUpMethod,
  app: p.clientType as RequesterApp,
  requestId: ctx.requestId ?? null,
});

/** The signed-in account's own tickets, in the application of its session. */
@ApiTags('support')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('support/tickets')
@RequirePermissions(Permission.SUPPORT_OWN)
export class SupportController {
  constructor(private readonly tickets: RequesterTickets) {}

  @Post()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Open a ticket, optionally about one of your orders. 422 SUPPORT_TOO_MANY_OPEN_TICKETS at the cap',
  })
  @ApiEnvelopedResponse(OwnTicketDto, { status: 201 })
  open(
    @CurrentPrincipal() p: Principal,
    @Body() body: OpenTicketDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.tickets.open(requester(p, ctx), body, key ?? '');
  }

  @Get()
  @ApiOperation({ summary: 'Your tickets opened from this application, newest first' })
  @ApiEnvelopedResponse(OwnTicketPageDto)
  list(
    @CurrentPrincipal() p: Principal,
    @Query() query: OwnTicketsQueryDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.tickets.list(requester(p, ctx), query);
  }

  @Get(':ticketId')
  @ApiOperation({ summary: 'One of your tickets with its conversation' })
  @ApiEnvelopedResponse(OwnTicketDto)
  get(
    @CurrentPrincipal() p: Principal,
    @Param('ticketId', new ParseUUIDPipe()) ticketId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.tickets.get(requester(p, ctx), ticketId);
  }

  @Post(':ticketId/messages')
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Reply. Reopens a resolved ticket inside the reopen window; 409 SUPPORT_TICKET_CLOSED or SUPPORT_TICKET_REOPEN_EXPIRED',
  })
  @ApiEnvelopedResponse(OwnTicketDto, { status: 201 })
  reply(
    @CurrentPrincipal() p: Principal,
    @Param('ticketId', new ParseUUIDPipe()) ticketId: string,
    @Body() body: ReplyDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.tickets.reply(requester(p, ctx), ticketId, body.body, key ?? '');
  }
}
