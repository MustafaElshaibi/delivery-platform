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
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { DeliveryWindowDto } from '../../merchants/merchants.public.js';
import { OkDto } from '../../../platform/http/ok.dto.js';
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
  INCIDENT_CAUSES,
} from '../application/courier-delivery.service.js';
import { PIN_PATTERN } from '../domain/delivery-pin.js';
import { DELIVERY_STATUSES, type DeliveryStatus } from '../domain/delivery-state.js';
import { CourierArrivalDto } from './courier-arrival.dto.js';
import { RouteService } from '../application/route.service.js';
import { CourierContactService } from '../application/courier-contact.service.js';
import {
  DeliveryChatDto,
  DeliveryMessagesDto,
  DeliveryMessagesSeenDto,
  SendDeliveryMessageDto,
} from './courier-contact.dto.js';
import { PointDto } from './point.dto.js';
import { RoadRouteDto } from './route.dto.js';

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
  @ApiPropertyOptional({
    example: '0427',
    description:
      "The customer's 6-digit delivery code, when `pinRequired` (D-025). Wrong codes count toward a limit.",
  })
  @IsOptional()
  @Matches(PIN_PATTERN)
  pin?: string;
}

export class ReleaseDto extends DeliveryActionDto {
  @ApiPropertyOptional({ example: 'Vehicle problem' })
  @IsOptional()
  @IsString()
  @Length(3, 200)
  reason?: string;
}

export class FailedDto extends DeliveryActionDto {
  @ApiProperty({ enum: INCIDENT_CAUSES }) @IsIn(INCIDENT_CAUSES) cause!: string;
  @ApiPropertyOptional({
    example: 2,
    description: 'Documented attempts to reach the customer (CUSTOMER_UNREACHABLE needs 2)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  contactAttempts?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(3, 1000) note?: string;
}

class CustomerContactDto {
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty() phone!: string;
  @ApiProperty() addressLabel!: string;
  @ApiProperty() addressDetails!: string;
  @ApiProperty({ type: String, nullable: true }) courierNotes!: string | null;
  @ApiProperty({ enum: ['CALL_ON_ARRIVAL', 'DO_NOT_RING'], isArray: true })
  deliveryInstructions!: string[];
}

class CourierHandoverDto {
  @ApiProperty({ enum: ['NOT_ISSUED', 'ACTIVE', 'EXPIRED', 'LOCKED', 'CONFIRMED'] })
  state!: string;
  @ApiProperty({ description: 'Wrong codes you may still enter' })
  attemptsLeft!: number;
}

class HandoverItemDto {
  @ApiProperty() name!: string;
  @ApiProperty() quantity!: number;
}

export class CurrentDeliveryDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ format: 'uuid', description: 'For a support ticket about this delivery' })
  orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ enum: DELIVERY_STATUSES }) status!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ example: 'READY' }) orderStatus!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: PointDto }) pickup!: PointDto;
  @ApiProperty({ type: PointDto }) dropoff!: PointDto;
  @ApiProperty({ type: CustomerContactDto }) customer!: CustomerContactDto;
  @ApiProperty({ type: [HandoverItemDto] }) items!: HandoverItemDto[];
  @ApiProperty() cashToCollectMinor!: string;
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
    description: 'Courier pay for this delivery (minor units), fixed at acceptance',
  })
  payoutMinor!: string | null;
  @ApiProperty({
    enum: ['STORE', 'PLATFORM'],
    description: "STORE: the merchant's own delivery; the cash is the merchant's",
  })
  leg!: string;
  @ApiProperty({ type: String, nullable: true, description: 'The merchant, on the store leg' })
  employerName!: string | null;
  @ApiProperty({ description: "The handover needs the customer's 6-digit code (D-025)" })
  pinRequired!: boolean;
  @ApiProperty({
    type: CourierHandoverDto,
    nullable: true,
    description: 'Handover confirmation (deliveries that need a code); the code is never sent',
  })
  handover!: CourierHandoverDto | null;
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
  @ApiProperty({ type: DeliveryChatDto, description: 'Messages with the customer' })
  messages!: DeliveryChatDto;
}

export class RouteFromDto {
  @ApiProperty({ example: 12.7797 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat!: number;
  @ApiProperty({ example: 45.0367 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng!: number;
}

export class CourierRouteDto {
  @ApiProperty({ enum: ['STORE', 'CUSTOMER'] }) target!: string;
  @ApiProperty({ type: PointDto }) destination!: PointDto;
  @ApiProperty({
    type: RoadRouteDto,
    nullable: true,
    description: "null: no road route now; open the phone's maps app",
  })
  route!: RoadRouteDto | null;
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
  constructor(
    private readonly deliveries: CourierDeliveryService,
    private readonly routes: RouteService,
    private readonly contact: CourierContactService,
  ) {}

  @Get('current')
  @ApiOperation({ summary: 'My active delivery with the handover details, or null' })
  @ApiEnvelopedResponse(CurrentDeliveryDto, { nullable: true })
  current(@CurrentPrincipal() p: Principal) {
    return this.deliveries.current(p.userId);
  }

  // POST, so that the courier's position is in no address and no log.
  @Post(':deliveryId/route')
  @HttpCode(200)
  @ApiOperation({
    summary: 'The road from where I am to the store, or to the customer after pickup',
  })
  @ApiEnvelopedResponse(CourierRouteDto)
  route(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) id: string,
    @Body() body: RouteFromDto,
  ) {
    return this.routes.forCourier(p.userId, id, { lat: body.lat, lng: body.lng });
  }

  @Get(':deliveryId/messages')
  @ApiOperation({ summary: 'Messages with the customer of the delivery under way' })
  @ApiEnvelopedResponse(DeliveryMessagesDto)
  messages(@CurrentPrincipal() p: Principal, @Param('deliveryId', new ParseUUIDPipe()) id: string) {
    return this.contact.thread({ author: 'COURIER', userId: p.userId, deliveryId: id });
  }

  @Post(':deliveryId/messages')
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Write to the customer. 409 DELIVERY_CHAT_CLOSED once the courier no longer has the order',
  })
  @ApiEnvelopedResponse(DeliveryMessagesDto, { status: 201 })
  sendMessage(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) id: string,
    @Body() body: SendDeliveryMessageDto,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.contact.send(
      { author: 'COURIER', userId: p.userId, deliveryId: id },
      body.body,
      key ?? '',
    );
  }

  @Post(':deliveryId/messages/seen')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark the messages of the customer as seen' })
  @ApiEnvelopedResponse(OkDto)
  async messagesSeen(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) id: string,
    @Body() body: DeliveryMessagesSeenDto,
  ): Promise<OkDto> {
    await this.contact.seen(
      { author: 'COURIER', userId: p.userId, deliveryId: id },
      body.lastMessageId,
    );
    return { status: 'ok' };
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

  @Post(':deliveryId/failed')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Report a failed delivery after pickup (D-009): an incident opens; you keep the goods until support resolves it',
  })
  @ApiEnvelopedResponse(DeliveryActionResultDto)
  failed(
    @CurrentPrincipal() p: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) id: string,
    @Body() body: FailedDto,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.run(p, id, 'failed', body, key);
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
