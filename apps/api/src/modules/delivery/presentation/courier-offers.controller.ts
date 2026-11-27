import { Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { CourierWorkService } from '../application/courier-work.service.js';

class PointDto {
  @ApiProperty() lat!: number;
  @ApiProperty() lng!: number;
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
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'integer', example: 2, description: 'Minor digits of the currency' })
  currencyExponent!: number;
  @ApiProperty() expiresAt!: Date;
  @ApiProperty({ description: 'By the server clock' }) secondsLeft!: number;
}

export class OfferAcceptedDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
}

export class OfferDeclinedDto {
  @ApiProperty({ example: 'ok' }) status!: string;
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
