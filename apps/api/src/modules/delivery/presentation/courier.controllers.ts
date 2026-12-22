import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsNumber,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { CourierLocationRateLimit } from '../../../platform/rate-limit/rate-limit.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { type CourierDecision, CourierService } from '../application/courier.service.js';

const VEHICLES = ['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT'] as const;
const STATUSES = ['APPLIED', 'APPROVED', 'REJECTED', 'SUSPENDED'] as const;
const KINDS = ['PLATFORM', 'MERCHANT'] as const;

export class CourierApplicationDto {
  @ApiProperty({ format: 'uuid', description: 'City the courier will work in' })
  @IsUUID()
  cityId!: string;
  @ApiProperty({ enum: VEHICLES }) @IsIn(VEHICLES) vehicleType!: (typeof VEHICLES)[number];
}

export class CourierApplicationCityDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty() nameEn!: string;
}

export class CourierDecisionDto {
  @ApiProperty({ description: 'Recorded in the audit log' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class AvailabilityDto {
  @ApiProperty() @IsBoolean() available!: boolean;
}

export class LocationFixDto {
  @ApiProperty({ example: 12.7797 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat!: number;
  @ApiProperty({ example: 45.0367 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng!: number;
  @ApiProperty({ description: 'Device time of the fix (ISO 8601)' })
  @IsDateString()
  recordedAt!: string;
}

class CourierLocationDto {
  @ApiProperty() lat!: number;
  @ApiProperty() lng!: number;
  @ApiProperty() recordedAt!: Date;
}

export class CourierDto {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({ enum: ['OFFLINE', 'AVAILABLE'] }) availability!: string;
  @ApiProperty({ enum: VEHICLES }) vehicleType!: string;
  @ApiProperty({ type: String, nullable: true }) statusReason!: string | null;
  @ApiProperty({ type: Date, nullable: true }) decidedAt!: Date | null;
  @ApiProperty({ type: CourierLocationDto, nullable: true }) location!: CourierLocationDto | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ enum: KINDS }) kind!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  employerMerchantId!: string | null;
  @ApiProperty({ type: String, nullable: true }) employerName!: string | null;
  @ApiProperty({ type: Date, nullable: true }) employmentEndedAt!: Date | null;
}

export class LocationResultDto {
  @ApiProperty({ description: 'false when the point was stored but flagged (not used)' })
  accepted!: boolean;
  @ApiPropertyOptional({ type: String, nullable: true, enum: ['STALE', 'IMPLAUSIBLE_SPEED'] })
  flag!: string | null;
}

/** Applying to become a courier (any signed-in account with a verified phone, D-022). */
@ApiTags('couriers')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('me/courier-application')
export class CourierApplicationController {
  constructor(private readonly couriers: CourierService) {}

  @Post()
  @ApiOperation({ summary: 'Apply to deliver in a city (re-apply after a rejection)' })
  @ApiEnvelopedResponse(CourierDto, { status: 201 })
  apply(
    @CurrentPrincipal() p: Principal,
    @Body() body: CourierApplicationDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.couriers.apply(p.userId, body, ctx);
  }

  @Get('cities')
  @ApiOperation({ summary: 'Cities a courier application can name (active, in an active market)' })
  @ApiEnvelopedResponse(CourierApplicationCityDto, { isArray: true })
  cities() {
    return this.couriers.applicationCities();
  }

  @Get()
  @ApiOperation({ summary: 'My courier application or profile' })
  @ApiEnvelopedResponse(CourierDto)
  mine(@CurrentPrincipal() p: Principal) {
    return this.couriers.view(p.userId);
  }
}

/** The courier app (approved couriers, courier.work). */
@ApiTags('couriers')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('courier/me')
@RequirePermissions(Permission.COURIER_WORK)
export class CourierSelfController {
  constructor(private readonly couriers: CourierService) {}

  @Get()
  @ApiOperation({ summary: 'My courier profile and availability' })
  @ApiEnvelopedResponse(CourierDto)
  me(@CurrentPrincipal() p: Principal) {
    return this.couriers.view(p.userId);
  }

  @Put('availability')
  @ApiOperation({ summary: 'Go online (AVAILABLE) or offline' })
  @ApiEnvelopedResponse(CourierDto)
  availability(@CurrentPrincipal() p: Principal, @Body() body: AvailabilityDto) {
    return this.couriers.setAvailability(p.userId, body.available);
  }

  @Post('location')
  @CourierLocationRateLimit()
  @ApiErrorResponses(429)
  @HttpCode(200)
  @ApiOperation({ summary: 'Report my position (while online or delivering)' })
  @ApiEnvelopedResponse(LocationResultDto)
  location(@CurrentPrincipal() p: Principal, @Body() body: LocationFixDto) {
    return this.couriers.reportLocation(p.userId, {
      lat: body.lat,
      lng: body.lng,
      recordedAt: new Date(body.recordedAt),
    });
  }
}

/** Operations: courier applications and status (couriers.manage). Every decision is audited. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/couriers')
@RequirePermissions(Permission.COURIERS_MANAGE)
export class AdminCouriersController {
  constructor(private readonly couriers: CourierService) {}

  @Get()
  @ApiOperation({ summary: 'Couriers and applications (newest first, 200)' })
  @ApiQuery({ name: 'status', enum: STATUSES, required: false })
  @ApiQuery({ name: 'cityId', format: 'uuid', required: false })
  @ApiQuery({ name: 'kind', enum: KINDS, required: false })
  @ApiEnvelopedResponse(CourierDto, { isArray: true })
  list(
    @Query('status') status?: string,
    @Query('cityId') cityId?: string,
    @Query('kind') kind?: string,
  ) {
    return this.couriers.list({
      kind: KINDS.includes(kind as (typeof KINDS)[number])
        ? (kind as (typeof KINDS)[number])
        : undefined,
      status: STATUSES.includes(status as (typeof STATUSES)[number])
        ? (status as (typeof STATUSES)[number])
        : undefined,
      cityId: cityId && /^[0-9a-f-]{36}$/i.test(cityId) ? cityId : undefined,
    });
  }

  @Get(':courierId')
  @ApiOperation({ summary: 'One courier' })
  @ApiEnvelopedResponse(CourierDto)
  get(@Param('courierId', new ParseUUIDPipe()) courierId: string) {
    return this.couriers.view(courierId);
  }

  @Post(':courierId/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve an application (grants the COURIER role)' })
  @ApiEnvelopedResponse(CourierDto)
  approve(
    @CurrentPrincipal() p: Principal,
    @Param('courierId', new ParseUUIDPipe()) id: string,
    @Body() body: CourierDecisionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.decide(p, id, 'approve', body, ctx);
  }

  @Post(':courierId/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reject an application' })
  @ApiEnvelopedResponse(CourierDto)
  reject(
    @CurrentPrincipal() p: Principal,
    @Param('courierId', new ParseUUIDPipe()) id: string,
    @Body() body: CourierDecisionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.decide(p, id, 'reject', body, ctx);
  }

  @Post(':courierId/suspend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Suspend (revokes the COURIER role and courier-app sessions)' })
  @ApiEnvelopedResponse(CourierDto)
  suspend(
    @CurrentPrincipal() p: Principal,
    @Param('courierId', new ParseUUIDPipe()) id: string,
    @Body() body: CourierDecisionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.decide(p, id, 'suspend', body, ctx);
  }

  @Post(':courierId/reinstate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Lift a suspension' })
  @ApiEnvelopedResponse(CourierDto)
  reinstate(
    @CurrentPrincipal() p: Principal,
    @Param('courierId', new ParseUUIDPipe()) id: string,
    @Body() body: CourierDecisionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.decide(p, id, 'reinstate', body, ctx);
  }

  private decide(
    principal: Principal,
    courierId: string,
    decision: CourierDecision,
    body: CourierDecisionDto,
    ctx: RequestContext,
  ) {
    return this.couriers.decide(courierId, decision, body.reason, { principal, ctx });
  }
}
