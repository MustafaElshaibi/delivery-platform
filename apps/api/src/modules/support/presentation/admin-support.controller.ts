import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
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
import { type Staff, SupportDesk } from '../application/support-desk.service.js';
import {
  AdminMessageDto,
  AdminOpenTicketDto,
  AdminTicketDto,
  AdminTicketPageDto,
  AdminTicketsQueryDto,
  AssignTicketDto,
  TicketCreatedDto,
  TicketMessageCreatedDto,
  TicketPriorityDto,
  TicketStatusDto,
} from './support.dto.js';
import { OrderParties } from '../../ordering/ordering.public.js';

const IDEMPOTENCY = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};

const staff = (p: Principal, ctx: RequestContext): Staff => ({
  userId: p.userId,
  requestId: ctx.requestId ?? null,
});

/**
 * The support desk (T-WEB-009). A ticket never changes an order, payment, refund, delivery or
 * role: staff act on those on their own screens, with their own permissions.
 */
@ApiTags('admin-support')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin/support/tickets')
export class AdminSupportController {
  constructor(
    private readonly desk: SupportDesk,
    private readonly orderRefs: OrderParties,
  ) {}

  @Get()
  @RequirePermissions(Permission.SUPPORT_READ)
  @ApiOperation({ summary: 'Tickets with filters and cursor pages' })
  @ApiEnvelopedResponse(AdminTicketPageDto)
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: AdminTicketsQueryDto,
    @ReqContext() ctx: RequestContext,
  ) {
    const page = await this.desk.list(staff(p, ctx), query);
    return { ...page, items: await this.orderRefs.numbered(page.items) };
  }

  @Get(':ticketId')
  @RequirePermissions(Permission.SUPPORT_READ)
  @ApiOperation({ summary: 'One ticket: every message (internal notes included) and its history' })
  @ApiEnvelopedResponse(AdminTicketDto)
  async get(@Param('ticketId', new ParseUUIDPipe()) ticketId: string) {
    return this.orderRefs.one(await this.desk.get(ticketId));
  }

  @Post()
  @RequirePermissions(Permission.SUPPORT_MANAGE)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary: 'Open a ticket for a requester, or a note-only ticket about an order or account',
  })
  @ApiEnvelopedResponse(TicketCreatedDto, { status: 201 })
  open(
    @CurrentPrincipal() p: Principal,
    @Body() body: AdminOpenTicketDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.desk.open(staff(p, ctx), body, key ?? '');
  }

  @Post(':ticketId/messages')
  @RequirePermissions(Permission.SUPPORT_MANAGE)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Add a reply (PUBLIC, notifies the requester) or an internal note' })
  @ApiEnvelopedResponse(TicketMessageCreatedDto, { status: 201 })
  message(
    @CurrentPrincipal() p: Principal,
    @Param('ticketId', new ParseUUIDPipe()) ticketId: string,
    @Body() body: AdminMessageDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.desk.addMessage(staff(p, ctx), ticketId, body, key ?? '');
  }

  @Post(':ticketId/assign')
  @HttpCode(200)
  @RequirePermissions(Permission.SUPPORT_MANAGE)
  @ApiOperation({
    summary: 'Assign to active support staff, or unassign. 409 SUPPORT_TICKET_CHANGED',
  })
  @ApiEnvelopedResponse(AdminTicketDto)
  async assign(
    @CurrentPrincipal() p: Principal,
    @Param('ticketId', new ParseUUIDPipe()) ticketId: string,
    @Body() body: AssignTicketDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(await this.desk.assign(staff(p, ctx), ticketId, body));
  }

  @Post(':ticketId/priority')
  @HttpCode(200)
  @RequirePermissions(Permission.SUPPORT_MANAGE)
  @ApiOperation({ summary: 'Change the priority (staff only; the requester never sees it)' })
  @ApiEnvelopedResponse(AdminTicketDto)
  async priority(
    @CurrentPrincipal() p: Principal,
    @Param('ticketId', new ParseUUIDPipe()) ticketId: string,
    @Body() body: TicketPriorityDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(await this.desk.setPriority(staff(p, ctx), ticketId, body));
  }

  @Post(':ticketId/status')
  @HttpCode(200)
  @RequirePermissions(Permission.SUPPORT_MANAGE)
  @ApiOperation({
    summary:
      'Move the ticket. 409 SUPPORT_TICKET_CHANGED, SUPPORT_TICKET_TRANSITION_NOT_ALLOWED or SUPPORT_TICKET_CLOSED',
  })
  @ApiEnvelopedResponse(AdminTicketDto)
  async status(
    @CurrentPrincipal() p: Principal,
    @Param('ticketId', new ParseUUIDPipe()) ticketId: string,
    @Body() body: TicketStatusDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(await this.desk.setStatus(staff(p, ctx), ticketId, body));
  }
}
