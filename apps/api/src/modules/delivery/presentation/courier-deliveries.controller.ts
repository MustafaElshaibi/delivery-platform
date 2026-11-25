import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import {
  type CourierAction,
  CourierDeliveryService,
} from '../application/courier-delivery.service.js';
import { DELIVERY_STATUSES, type DeliveryStatus } from '../domain/delivery-state.js';

const IDEMPOTENCY = { name: 'Idempotency-Key', required: true, description: '8–128 chars' };
const MINOR = /^[0-9]{1,16}$/;

export class DeliveryActionDto {
  @ApiPropertyOptional({
    enum: DELIVERY_STATUSES,
    description: 'The status the app showed; a different current status is a 409',
  })
  @IsOptional()
  @IsIn(DELIVERY_STATUSES)
  expectedStatus?: DeliveryStatus;
}

export class DeliveredDto extends DeliveryActionDto {
  @ApiProperty({ example: '170000', description: 'Cash kept after any change (minor units)' })
  @Matches(MINOR)
  collectedMinor!: string;
  @ApiPropertyOptional({ example: '0', description: 'Change handed back (minor units)' })
  @IsOptional()
  @Matches(MINOR)
  changeReturnedMinor?: string;
  @ApiPropertyOptional({ description: 'The customer disputes the amount' })
  @IsOptional()
  @IsBoolean()
  disputed?: boolean;
}

export class ReleaseDto extends DeliveryActionDto {
  @ApiPropertyOptional({ example: 'Vehicle problem' })
  @IsOptional()
  @IsString()
  @Length(3, 200)
  reason?: string;
}

class PointDto {
  @ApiProperty() lat!: number;
  @ApiProperty() lng!: number;
}

class CustomerContactDto {
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty() phone!: string;
  @ApiProperty() addressLabel!: string;
  @ApiProperty() addressDetails!: string;
  @ApiProperty({ type: String, nullable: true }) courierNotes!: string | null;
}

class HandoverItemDto {
  @ApiProperty() name!: string;
  @ApiProperty() quantity!: number;
}

export class CurrentDeliveryDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ enum: DELIVERY_STATUSES }) status!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ example: 'READY' }) orderStatus!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: PointDto }) pickup!: PointDto;
  @ApiProperty({ type: PointDto }) dropoff!: PointDto;
  @ApiProperty({ type: CustomerContactDto }) customer!: CustomerContactDto;
  @ApiProperty({ type: [HandoverItemDto] }) items!: HandoverItemDto[];
  @ApiProperty() cashToCollectMinor!: string;
  @ApiProperty() currency!: string;
}

export class DeliveryActionResultDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ enum: DELIVERY_STATUSES }) from!: string;
  @ApiProperty({ enum: DELIVERY_STATUSES }) to!: string;
  @ApiProperty() version!: number;
  @ApiPropertyOptional({ enum: ['EXACT', 'SHORT', 'OVER', 'DISPUTED'] })
  collectionOutcome?: string;
}

/**
 * The courier's delivery (courier.work). Customer details are returned only while the courier
 * holds the current assignment (D-023). Every action needs an Idempotency-Key.
 */
@ApiTags('couriers')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('courier/deliveries')
@RequirePermissions(Permission.COURIER_WORK)
export class CourierDeliveriesController {
  constructor(private readonly deliveries: CourierDeliveryService) {}

  @Get('current')
  @ApiOperation({ summary: 'My active delivery with the handover details, or null' })
  @ApiEnvelopedResponse(CurrentDeliveryDto)
  current(@CurrentPrincipal() p: Principal) {
    return this.deliveries.current(p.userId);
  }

  @Post(':deliveryId/arrived')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'At the store (ASSIGNED → AT_STORE)' })
  @ApiEnvelopedResponse(DeliveryActionResultDto)
  arrived(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) id: string,
    @Body() body: DeliveryActionDto,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.run(p, id, 'arrived', body, key);
  }

  @Post(':deliveryId/picked-up')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Picked up (needs the order READY; 409 ORDER_NOT_READY otherwise)' })
  @ApiEnvelopedResponse(DeliveryActionResultDto)
  pickedUp(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) id: string,
    @Body() body: DeliveryActionDto,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.run(p, id, 'picked-up', body, key);
  }

  @Post(':deliveryId/departed')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'On the way to the customer (PICKED_UP → EN_ROUTE)' })
  @ApiEnvelopedResponse(DeliveryActionResultDto)
  departed(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) id: string,
    @Body() body: DeliveryActionDto,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.run(p, id, 'departed', body, key);
  }

  @Post(':deliveryId/delivered')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Handed over with the cash collected: payment COLLECTED, order COMPLETED (discrepancies are recorded)',
  })
  @ApiEnvelopedResponse(DeliveryActionResultDto)
  delivered(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) id: string,
    @Body() body: DeliveredDto,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.run(p, id, 'delivered', body, key);
  }

  @Post(':deliveryId/release')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Give the delivery back before pickup (it is offered to others)' })
  @ApiEnvelopedResponse(DeliveryActionResultDto)
  release(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) id: string,
    @Body() body: ReleaseDto,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.run(p, id, 'release', body, key);
  }

  private run(
    p: Principal,
    id: string,
    action: CourierAction,
    body: object,
    key: string | undefined,
  ) {
    return this.deliveries.act(p.userId, id, action, body, key ?? '');
  }
}
