import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsIn, IsString, IsUUID, Length } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { CourierService } from '../application/courier.service.js';
import { DispatchService } from '../application/dispatch.service.js';
import { IncidentService } from '../application/incident.service.js';

const RESOLUTIONS = ['RETURNED_TO_STORE', 'DISPOSED', 'LOST'] as const;
const PARTIES = ['CUSTOMER', 'COURIER', 'MERCHANT', 'PLATFORM', 'UNDETERMINED'] as const;

export class ResolveIncidentDto {
  @ApiProperty({ enum: RESOLUTIONS }) @IsIn(RESOLUTIONS) resolution!: (typeof RESOLUTIONS)[number];
  @ApiProperty({ enum: PARTIES, description: 'Never assumed: choose after review' })
  @IsIn(PARTIES)
  responsibleParty!: (typeof PARTIES)[number];
  @ApiProperty({ description: 'Recorded in the audit log' })
  @IsString()
  @Length(3, 1000)
  note!: string;
}

export class ManualAssignDto {
  @ApiProperty({ format: 'uuid', description: 'An online, approved courier of the same market' })
  @IsUUID()
  courierId!: string;
  @ApiProperty({ description: 'Recorded in the audit log' })
  @IsString()
  @Length(3, 300)
  reason!: string;
}

export class AssignedDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
}

export class IncidentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) courierId!: string | null;
  @ApiProperty() cause!: string;
  @ApiProperty({ enum: ['OPEN', 'RESOLVED'] }) status!: string;
  @ApiProperty() contactAttempts!: number;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: Date, nullable: true }) storeConfirmedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true, enum: RESOLUTIONS }) resolution!: string | null;
  @ApiProperty({ type: String, nullable: true, enum: PARTIES }) responsibleParty!: string | null;
  @ApiProperty({ type: String, nullable: true }) resolutionNote!: string | null;
  @ApiProperty({ type: Date, nullable: true }) resolvedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
}

export class EscalatedDeliveryDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty() status!: string;
  @ApiProperty() offersMade!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['OFFERS_EXHAUSTED', 'SEARCH_TIMEOUT', 'PAYOUT_NOT_CONFIGURED'],
  })
  escalationReason!: string | null;
  @ApiProperty({ type: Date, nullable: true }) escalatedAt!: Date | null;
  @ApiProperty({ type: Date, nullable: true }) searchingSince!: Date | null;
}

export class AssignableCourierDto {
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ enum: ['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT'] }) vehicleType!: string;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Metres from the store (null: no location reported yet)',
  })
  distanceM!: number | null;
  @ApiProperty({ type: Date, nullable: true }) locationAt!: Date | null;
  @ApiProperty({ description: 'Holds an offer for another delivery (assigning withdraws it)' })
  pendingOffer!: boolean;
}

/** Operations and support: escalated searches and failed-delivery incidents (deliveries.manage). */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin')
@RequirePermissions(Permission.DELIVERIES_MANAGE)
export class AdminDeliveriesController {
  constructor(
    private readonly incidents: IncidentService,
    private readonly dispatch: DispatchService,
    private readonly couriers: CourierService,
  ) {}

  @Get('deliveries/:deliveryId/assignable-couriers')
  @ApiOperation({
    summary:
      'Couriers this delivery can be assigned to by hand: same market, approved, online, holding nothing; nearest first (50)',
  })
  @ApiEnvelopedResponse(AssignableCourierDto, { isArray: true })
  assignable(@Param('deliveryId', new ParseUUIDPipe()) deliveryId: string) {
    return this.couriers.assignableFor(deliveryId);
  }

  @Post('deliveries/:deliveryId/assign')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Assign a searching delivery to a chosen courier (T-DELIVERY-008): same eligibility checks as an acceptance; audited',
  })
  @ApiEnvelopedResponse(AssignedDto)
  assign(
    @CurrentPrincipal() principal: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
    @Body() body: ManualAssignDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.dispatch.assignManually(deliveryId, body.courierId, body.reason, {
      userId: principal.userId,
      requestId: ctx.requestId ?? null,
    });
  }

  @Get('deliveries/escalated')
  @ApiOperation({
    summary:
      'Deliveries still waiting for a courier after escalation (D-008), longest waiting first (at most 200), optionally of one market',
  })
  @ApiQuery({ name: 'marketId', required: false, format: 'uuid' })
  @ApiEnvelopedResponse(EscalatedDeliveryDto, { isArray: true })
  escalated(@Query('marketId', new ParseUUIDPipe({ optional: true })) marketId?: string) {
    return this.incidents.escalated(marketId);
  }

  @Get('delivery-incidents')
  @ApiOperation({ summary: 'Failed-delivery incidents (newest first, 200)' })
  @ApiQuery({ name: 'status', enum: ['OPEN', 'RESOLVED'], required: false })
  @ApiEnvelopedResponse(IncidentDto, { isArray: true })
  list(@Query('status') status?: string) {
    return this.incidents.list(status === 'OPEN' || status === 'RESOLVED' ? status : undefined);
  }

  @Post('delivery-incidents/:incidentId/resolve')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Resolve: the order becomes FULFILLMENT_FAILED; RETURNED_TO_STORE needs the branch confirmation',
  })
  @ApiEnvelopedResponse(IncidentDto)
  resolve(
    @CurrentPrincipal() principal: Principal,
    @Param('incidentId', new ParseUUIDPipe()) incidentId: string,
    @Body() body: ResolveIncidentDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.incidents.resolve(incidentId, body, { principal, ctx });
  }
}

/** The branch confirms it received the goods of a failed delivery back (orders.handle). */
@ApiTags('merchant')
@ApiErrorResponses(401, 403, 404)
@Controller('merchant/orders')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class MerchantReturnsController {
  constructor(private readonly incidents: IncidentService) {}

  @Post(':orderId/confirm-return')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Goods of a failed delivery are back in the store (repeating it keeps the first confirmation)',
  })
  @ApiEnvelopedResponse(IncidentDto)
  confirm(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    return this.incidents.confirmReturn(p, orderId);
  }
}
