import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { IsDateString } from 'class-validator';
import { DeliveryWindowDto } from '../../merchants/merchants.public.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { CourierArrivalDto } from './courier-arrival.dto.js';
import { CourierWorkService } from '../application/courier-work.service.js';
import { PointDto } from './point.dto.js';

class WaitingRateDto {
  @ApiProperty({ description: 'Minor units per whole minute beyond the grace period' })
  perMinuteMinor!: string;
  @ApiProperty({ description: 'Minutes at the branch that are not paid' }) graceMinutes!: number;
  @ApiProperty({ type: String, nullable: true, description: 'Most paid per delivery' })
  capMinor!: string | null;
}

export class OfferAdditionsDto {
  @ApiProperty({ type: WaitingRateDto, nullable: true }) waiting!: WaitingRateDto | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Paid once when a delivery fails and the courier is not responsible',
  })
  failedDeliveryMinor!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Paid once for bringing the goods back after such a failure',
  })
  returnTripMinor!: string | null;
}

export class OfferDto {
  @ApiProperty({ format: 'uuid' }) offerId!: string;
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: PointDto }) pickup!: PointDto;
  @ApiProperty({ description: 'Straight-line estimate (not road distance)' })
  distanceToStoreM!: number;
  @ApiProperty({ description: 'Straight-line store → drop-off estimate' }) tripDistanceM!: number;
  @ApiProperty({ description: 'Cash to collect from the customer (minor units)' })
  cashToCollectMinor!: string;
  @ApiPropertyOptional({
    enum: ['CASH', 'ONLINE'],
    description: 'ONLINE: already paid, nothing to collect. Absent from an older API',
  })
  paymentMethod?: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The note the customer said they will pay with; null when not said or too small',
  })
  customerPaysWithMinor!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Change to bring, from the current cash to collect; null when not said',
  })
  changeNeededMinor!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'integer', example: 2, description: 'Minor digits of the currency' })
  currencyExponent!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Courier pay for this delivery (minor units); what the assignment will carry. Null on the store leg',
  })
  payoutMinor!: string | null;
  @ApiProperty({
    type: OfferAdditionsDto,
    nullable: true,
    description: 'Extra pay that could apply, at the rates fixed for this offer; null if none set',
  })
  additions!: OfferAdditionsDto | null;
  @ApiProperty({ enum: ['STORE', 'PLATFORM'] }) leg!: string;
  @ApiProperty({ type: String, nullable: true, description: 'The merchant, on the store leg' })
  employerName!: string | null;
  @ApiProperty() expiresAt!: Date;
  @ApiProperty({ description: 'By the server clock' }) secondsLeft!: number;
  @ApiProperty({
    type: DeliveryWindowDto,
    nullable: true,
    description: 'Set for an order for a later time: deliver inside it (T-ORDER-011)',
  })
  deliveryWindow!: DeliveryWindowDto | null;
  @ApiPropertyOptional({
    type: CourierArrivalDto,
    nullable: true,
    description: 'When the customer expects it (D-175); null or left out without an arrival time',
  })
  arrival?: CourierArrivalDto | null;
}

class EarnedDeliveryDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty() deliveredAt!: Date;
  @ApiProperty({ type: String, nullable: true, description: 'Minor units' })
  payoutMinor!: string | null;
}

class EarnedAdditionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ enum: ['WAITING_TIME', 'FAILED_DELIVERY', 'RETURN_TRIP', 'BONUS', 'ADJUSTMENT'] })
  kind!: string;
  @ApiProperty({ description: 'Minor units' }) amountMinor!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ description: 'Reversed by Finance: not part of additionsMinor' })
  reversed!: boolean;
}

export class EarningsDto {
  @ApiProperty() since!: Date;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'integer', example: 2 }) currencyExponent!: number;
  @ApiProperty({ description: 'Sum of the pay of every delivery since (minor units)' })
  totalMinor!: string;
  @ApiProperty({ description: 'Deliveries since (the list holds the newest 200)' }) count!: number;
  @ApiProperty({ type: [EarnedDeliveryDto] }) deliveries!: EarnedDeliveryDto[];
  @ApiProperty({
    description: 'Approved extra pay created since (minor units), on top of totalMinor',
  })
  additionsMinor!: string;
  @ApiProperty({ type: [EarnedAdditionDto], description: 'The newest 200' })
  additions!: EarnedAdditionDto[];
}

class EarningsQuery {
  @IsDateString()
  since!: string;
}

export class OfferAcceptedDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
}

export class OfferDeclinedDto {
  @ApiProperty({ example: 'ok' }) status!: string;
}

/**
 * The signed-in courier's pay for delivered deliveries (D-011), e.g. today or the last 7 days.
 * Paying it out is settlement (Phase 8).
 */
@ApiTags('couriers')
@ApiErrorResponses(400, 401, 403)
@Controller('courier/earnings')
@RequirePermissions(Permission.COURIER_WORK)
export class CourierEarningsController {
  constructor(private readonly work: CourierWorkService) {}

  @Get()
  @ApiOperation({ summary: 'My pay for deliveries delivered since a time (at most 31 days back)' })
  @ApiQuery({ name: 'since', type: String, format: 'date-time' })
  @ApiEnvelopedResponse(EarningsDto)
  earnings(@CurrentPrincipal() p: Principal, @Query() q: EarningsQuery) {
    return this.work.earnings(p.userId, new Date(q.since));
  }
}

/** Offers for the signed-in courier (courier.work). One offer at a time (D-008). */
@ApiTags('couriers')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('courier/offers')
@RequirePermissions(Permission.COURIER_WORK)
export class CourierOffersController {
  constructor(private readonly work: CourierWorkService) {}

  @Get('current')
  @ApiOperation({ summary: 'My pending offer, or null (no customer details before acceptance)' })
  @ApiEnvelopedResponse(OfferDto, { nullable: true })
  current(@CurrentPrincipal() p: Principal) {
    return this.work.currentOffer(p.userId);
  }

  @Post(':offerId/accept')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '8–128 chars' })
  @ApiOperation({
    summary: 'Accept (409 OFFER_NOT_AVAILABLE when expired or taken; exactly one courier wins)',
  })
  @ApiEnvelopedResponse(OfferAcceptedDto)
  accept(
    @CurrentPrincipal() p: Principal,
    @Param('offerId', new ParseUUIDPipe()) offerId: string,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.work.accept(p.userId, offerId, key ?? '');
  }

  @Post(':offerId/decline')
  @HttpCode(200)
  @ApiOperation({ summary: 'Decline; the next courier is offered the delivery' })
  @ApiEnvelopedResponse(OfferDeclinedDto)
  async decline(
    @CurrentPrincipal() p: Principal,
    @Param('offerId', new ParseUUIDPipe()) offerId: string,
  ) {
    await this.work.decline(p.userId, offerId);
    return { status: 'ok' };
  }
}
