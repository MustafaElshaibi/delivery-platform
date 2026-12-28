import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { CourierContactService } from '../application/courier-contact.service.js';
import { CourierService } from '../application/courier.service.js';
import { CustodyTransferService } from '../application/custody-transfer.service.js';
import { DeliveryPinService } from '../application/delivery-pin.service.js';
import { DispatchService } from '../application/dispatch.service.js';
import { IncidentService } from '../application/incident.service.js';
import { StaffDeliveryMessageDto } from './courier-contact.dto.js';

const RESOLUTIONS = [
  'RETURNED_TO_STORE',
  'DISPOSED',
  'LOST',
  'DELIVERED_LATER_BY_SUPPORT',
] as const;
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
  @ApiPropertyOptional({
    description:
      'DELIVERED_LATER_BY_SUPPORT with cash: the amount the courier kept, in minor units',
    example: '280000',
  })
  @IsOptional()
  @Matches(/^[0-9]{1,15}$/)
  collectedMinor?: string;
  @ApiPropertyOptional({ description: 'DELIVERED_LATER_BY_SUPPORT only, in minor units' })
  @IsOptional()
  @Matches(/^[0-9]{1,15}$/)
  changeReturnedMinor?: string;
  @ApiPropertyOptional({ description: 'DELIVERED_LATER_BY_SUPPORT only: the amount is disputed' })
  @IsOptional()
  @IsBoolean()
  disputed?: boolean;
}

export class ReassignDto {
  @ApiProperty({ format: 'uuid', description: 'The online, approved courier receiving the goods' })
  @IsUUID()
  courierId!: string;
  @ApiProperty({
    format: 'uuid',
    description: 'The assignment the screen showed; refused if custody changed since',
  })
  @IsUUID()
  expectedAssignmentId!: string;
  @ApiProperty({ description: 'Why the courier changes; recorded and audited' })
  @IsString()
  @Length(3, 300)
  reason!: string;
  @ApiProperty({
    description: 'How the handover of the goods was verified (who confirmed, where, when)',
  })
  @IsString()
  @Length(3, 1000)
  evidence!: string;
}

export class CustodyTransferDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ format: 'uuid' }) fromCourierId!: string;
  @ApiProperty() fromCourierName!: string;
  @ApiProperty({ format: 'uuid' }) toCourierId!: string;
  @ApiProperty() toCourierName!: string;
  @ApiProperty({ enum: ['PICKED_UP', 'EN_ROUTE'] }) deliveryStatus!: string;
  @ApiProperty({ type: String, nullable: true }) paymentStatus!: string | null;
  @ApiProperty({ description: 'Cash the new courier has to collect (minor units)' })
  expectedCashMinor!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() reason!: string;
  @ApiProperty() evidence!: string;
  @ApiProperty({ format: 'uuid' }) recordedBy!: string;
  @ApiProperty() createdAt!: Date;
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

export class MoveToPlatformLegDto {
  @ApiProperty({ description: 'Recorded in the audit log' })
  @IsString()
  @Length(3, 300)
  reason!: string;
  @ApiProperty({
    minimum: 0,
    description: 'The delivery version the screen showed; refused if it changed',
  })
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  expectedVersion!: number;
}

export class PlatformLegDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ enum: ['PLATFORM'] }) leg!: string;
  @ApiProperty() version!: number;
}

export class SupportHandoverDto {
  @ApiProperty({
    description:
      'How the customer was verified (e.g. called on the order phone). Recorded in the audit log.',
  })
  @IsString()
  @Length(3, 300)
  reason!: string;
}

export class HandoverStateDto {
  @ApiProperty({ enum: ['NOT_ISSUED', 'ACTIVE', 'EXPIRED', 'LOCKED', 'CONFIRMED'] })
  state!: string;
  @ApiProperty({ description: 'Wrong codes the courier may still enter' })
  attemptsLeft!: number;
}

export class PendingHandoverDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) courierId!: string | null;
  @ApiProperty({ enum: ['ASSIGNED', 'AT_STORE', 'PICKED_UP', 'EN_ROUTE'] })
  deliveryStatus!: string;
  @ApiProperty({ enum: ['NOT_ISSUED', 'ACTIVE', 'EXPIRED', 'LOCKED'] }) state!: string;
  @ApiProperty() attemptsLeft!: number;
  @ApiProperty() updatedAt!: Date;
}

export class AssignedDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
}

export class IncidentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) courierId!: string | null;
  @ApiProperty({ description: 'Cash that was to be collected (minor units)' })
  expectedCashMinor!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() currencyExponent!: number;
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
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ enum: ['PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM'] })
  mode!: string;
  @ApiProperty({ enum: ['STORE', 'PLATFORM'], description: 'Whose couriers are offered it now' })
  leg!: string;
  @ApiProperty() version!: number;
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
  @ApiProperty({ enum: ['PLATFORM', 'MERCHANT'] }) kind!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  employerMerchantId!: string | null;
  @ApiProperty({ type: String, nullable: true }) employerName!: string | null;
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
    private readonly pins: DeliveryPinService,
    private readonly custody: CustodyTransferService,
    private readonly contact: CourierContactService,
  ) {}

  @Get('deliveries/:deliveryId/messages')
  @ApiOperation({
    summary:
      'What the customer and the couriers of a delivery wrote to each other, for a complaint; each reading is audited',
  })
  @ApiEnvelopedResponse(StaffDeliveryMessageDto, { isArray: true })
  messages(
    @CurrentPrincipal() principal: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.contact.forStaff(deliveryId, {
      userId: principal.userId,
      requestId: ctx.requestId ?? null,
    });
  }

  @Get('deliveries/handover-pending')
  @ApiOperation({
    summary:
      "Deliveries in progress whose handover still needs the customer's code (D-025), locked first (at most 200); never the code",
  })
  @ApiQuery({ name: 'marketId', required: false, format: 'uuid' })
  @ApiEnvelopedResponse(PendingHandoverDto, { isArray: true })
  pendingHandovers(@Query('marketId', new ParseUUIDPipe({ optional: true })) marketId?: string) {
    return this.pins.pendingHandovers(marketId);
  }

  @Post('deliveries/:deliveryId/handover-confirmation')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Support fallback for the delivery PIN (D-025): confirm the handover after verifying the customer another way. Audited; the courier still records the cash.',
  })
  @ApiEnvelopedResponse(HandoverStateDto)
  confirmHandover(
    @CurrentPrincipal() principal: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
    @Body() body: SupportHandoverDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.pins.confirmBySupport(deliveryId, body.reason, {
      userId: principal.userId,
      requestId: ctx.requestId ?? null,
    });
  }

  @Get('deliveries/:deliveryId/assignable-couriers')
  @ApiOperation({
    summary:
      "Couriers this delivery can be assigned to by hand: same market, approved, online, holding nothing, of the delivery's leg; nearest first (50)",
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

  @Post('deliveries/:deliveryId/platform-leg')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Move a STORE_FIRST delivery still waiting for a store courier to platform couriers (D-014): recorded, audited; the customer total does not change',
  })
  @ApiEnvelopedResponse(PlatformLegDto)
  platformLeg(
    @CurrentPrincipal() principal: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
    @Body() body: MoveToPlatformLegDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.dispatch.moveToPlatformLeg(deliveryId, body, {
      userId: principal.userId,
      requestId: ctx.requestId ?? null,
    });
  }

  @Post('deliveries/:deliveryId/reassign')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Move a picked-up delivery to another courier and record the custody transfer (D-008): same eligibility checks as an assignment; audited',
  })
  @ApiEnvelopedResponse(CustodyTransferDto)
  reassign(
    @CurrentPrincipal() principal: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
    @Body() body: ReassignDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.custody.reassign(deliveryId, body, {
      userId: principal.userId,
      requestId: ctx.requestId ?? null,
    });
  }

  @Get('deliveries/:deliveryId/custody-transfers')
  @ApiOperation({ summary: 'Custody transfers of a delivery, oldest first' })
  @ApiEnvelopedResponse(CustodyTransferDto, { isArray: true })
  transfers(@Param('deliveryId', new ParseUUIDPipe()) deliveryId: string) {
    return this.custody.list(deliveryId);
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
      'Resolve: the order becomes FULFILLMENT_FAILED (RETURNED_TO_STORE needs the branch confirmation), or COMPLETED for DELIVERED_LATER_BY_SUPPORT',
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
