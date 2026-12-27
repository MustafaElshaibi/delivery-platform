import { Controller, Get, Header, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { DispatchMapService } from '../application/dispatch-map.service.js';
import { DELIVERY_STATUSES } from '../domain/delivery-state.js';
import { PointDto } from './point.dto.js';
import { RoadRouteDto } from './route.dto.js';

class DispatchMapQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
}

export class CourierPositionDto extends PointDto {
  @ApiProperty({ type: Date }) recordedAt!: Date;
}

export class MapCourierDto {
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ enum: ['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT'] }) vehicleType!: string;
  @ApiProperty({ enum: ['PLATFORM', 'MERCHANT'] }) kind!: string;
  @ApiProperty({
    enum: ['FREE', 'OFFERED', 'BUSY'],
    description: 'OFFERED: has an offer to answer; BUSY: holds a delivery',
  })
  state!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) deliveryId!: string | null;
  @ApiProperty({ type: CourierPositionDto, nullable: true }) position!: CourierPositionDto | null;
  @ApiProperty({ description: 'No position, or one too old for dispatch' }) stale!: boolean;
}

export class MapDeliveryDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ enum: DELIVERY_STATUSES }) status!: string;
  @ApiProperty({ enum: ['PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM'] })
  mode!: string;
  @ApiProperty({ enum: ['STORE', 'PLATFORM'], description: 'Whose couriers are offered it now' })
  leg!: string;
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) courierId!: string | null;
  @ApiProperty({ type: PointDto }) pickup!: PointDto;
  @ApiProperty({ type: PointDto, description: 'Where it goes, rounded to about 100 m' })
  dropoffArea!: PointDto;
  @ApiProperty({ type: Date, nullable: true }) searchingSince!: Date | null;
  @ApiProperty({ description: 'Nobody accepted it: assign a courier' }) escalated!: boolean;
}

export class DispatchMapDto {
  @ApiProperty({ type: MapCourierDto, isArray: true }) couriers!: MapCourierDto[];
  @ApiProperty({ type: MapDeliveryDto, isArray: true }) deliveries!: MapDeliveryDto[];
  @ApiProperty({ description: 'More than 500 couriers or deliveries exist' }) truncated!: boolean;
  @ApiProperty({ type: Date }) asOf!: Date;
}

export class MapAreaDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() active!: boolean;
  @ApiProperty({
    type: 'object',
    description: 'GeoJSON MultiPolygon, positions [lng, lat]',
    additionalProperties: true,
  })
  boundary!: Record<string, unknown>;
}

export class MapStoreDto extends PointDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['ACTIVE', 'PAUSED', 'SUSPENDED'] }) status!: string;
  @ApiProperty({ example: 'grocery', description: 'Icon of the kind of store' }) icon!: string;
}

export class DispatchMapPlacesDto {
  @ApiProperty({ type: MapAreaDto, isArray: true }) areas!: MapAreaDto[];
  @ApiProperty({ type: MapStoreDto, isArray: true }) stores!: MapStoreDto[];
}

export class MapDeliveryDetailDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ enum: DELIVERY_STATUSES }) status!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) courierId!: string | null;
  @ApiProperty({ type: PointDto }) pickup!: PointDto;
  @ApiProperty({ type: PointDto }) dropoff!: PointDto;
  @ApiProperty({
    type: RoadRouteDto,
    nullable: true,
    description:
      'From the courier to the next stop, or from the store to the customer while nobody holds it; null without a routing provider',
  })
  route!: RoadRouteDto | null;
}

/**
 * The live map (ADR-0053). It shows where couriers are, so it needs both permissions: Operations
 * and super admins, not Support.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/dispatch-map')
@RequirePermissions(Permission.DELIVERIES_MANAGE, Permission.COURIERS_MANAGE)
export class AdminDispatchMapController {
  constructor(private readonly map: DispatchMapService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Couriers on duty and open deliveries of a market, now' })
  @ApiEnvelopedResponse(DispatchMapDto)
  live(@Query() { marketId }: DispatchMapQueryDto) {
    return this.map.live(marketId);
  }

  @Get('places')
  @ApiOperation({ summary: 'Service areas and branches of a market, to draw under the live map' })
  @ApiEnvelopedResponse(DispatchMapPlacesDto)
  places(@Query() { marketId }: DispatchMapQueryDto) {
    return this.map.places(marketId);
  }

  @Get('deliveries/:deliveryId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'One delivery with its exact address and road route; audited' })
  @ApiEnvelopedResponse(MapDeliveryDetailDto)
  delivery(
    @CurrentPrincipal() principal: Principal,
    @Param('deliveryId', new ParseUUIDPipe()) deliveryId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.map.delivery(deliveryId, {
      userId: principal.userId,
      requestId: ctx.requestId ?? null,
    });
  }
}
