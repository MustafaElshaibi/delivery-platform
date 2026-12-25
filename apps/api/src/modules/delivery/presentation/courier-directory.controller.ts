import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { CourierDirectoryService } from '../application/courier-directory.service.js';

const STATUSES = ['APPLIED', 'APPROVED', 'SUSPENDED', 'REJECTED'] as const;
const VEHICLES = ['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT'] as const;
const KINDS = ['PLATFORM', 'MERCHANT'] as const;
const BOOL = ['true', 'false'] as const;
const flag = (value?: string) => (value === undefined ? undefined : value === 'true');

export class CourierDirectoryQueryDto {
  @ApiPropertyOptional({ description: 'Name, or at least the last 4 digits of the phone' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  q?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cityId?: string;
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: (typeof STATUSES)[number];
  @ApiPropertyOptional({ enum: KINDS, description: 'Platform or merchant couriers' })
  @IsOptional()
  @IsIn(KINDS)
  kind?: (typeof KINDS)[number];
  @ApiPropertyOptional({ enum: BOOL, description: 'Online: approved and available' })
  @IsOptional()
  @IsIn(BOOL)
  online?: string;
  @ApiPropertyOptional({ enum: BOOL, description: 'The account is suspended' })
  @IsOptional()
  @IsIn(BOOL)
  suspended?: string;
  @ApiPropertyOptional({ enum: BOOL, description: 'Cash exposure above the effective limit' })
  @IsOptional()
  @IsIn(BOOL)
  cashOverLimit?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cursor?: string;
}

class DirectoryMarketDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}

class DirectoryCityDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty({ type: String, nullable: true }) marketId!: string | null;
}

export class CourierDirectoryOptionsDto {
  @ApiProperty({ type: [DirectoryMarketDto] }) markets!: DirectoryMarketDto[];
  @ApiProperty({ type: [DirectoryCityDto] }) cities!: DirectoryCityDto[];
}

class CourierDirectoryBaseDto {
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty() accountSuspended!: boolean;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
  @ApiProperty() cityNameAr!: string;
  @ApiProperty() cityNameEn!: string;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty() online!: boolean;
  @ApiProperty({ enum: VEHICLES }) vehicleType!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ enum: KINDS }) kind!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  employerMerchantId!: string | null;
  @ApiProperty({ type: String, nullable: true }) employerName!: string | null;
}

export class CourierDirectoryRowDto extends CourierDirectoryBaseDto {
  @ApiProperty({ type: String, nullable: true, example: '*********4567' })
  phoneMasked!: string | null;
}

export class CourierDirectoryPageDto {
  @ApiProperty({ type: [CourierDirectoryRowDto] }) items!: CourierDirectoryRowDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as `cursor` for the next page; a page may be short while this is set',
  })
  nextCursor!: string | null;
}

class DirectoryDeliveryDto {
  @ApiProperty({ format: 'uuid' }) deliveryId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty() status!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty() createdAt!: Date;
}

class DirectoryIncidentDto {
  @ApiProperty({ format: 'uuid' }) incidentId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty() cause!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ type: String, nullable: true }) resolution!: string | null;
  @ApiProperty({ type: String, nullable: true }) responsibleParty!: string | null;
  @ApiProperty() createdAt!: Date;
}

export class CourierDirectoryProfileDto extends CourierDirectoryBaseDto {
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ type: String, nullable: true }) statusReason!: string | null;
  @ApiProperty({ type: Date, nullable: true }) lastLocationAt!: Date | null;
  @ApiProperty({ type: DirectoryDeliveryDto, nullable: true })
  currentDelivery!: DirectoryDeliveryDto | null;
  @ApiProperty({ type: [DirectoryDeliveryDto] }) recentDeliveries!: DirectoryDeliveryDto[];
  @ApiProperty({ type: [DirectoryIncidentDto] }) incidents!: DirectoryIncidentDto[];
}

/**
 * Courier directory for Operations and Support (T-WEB-006): delivery oversight plus the cash read,
 * because the cash filter reveals custody. Read-only.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/directory/couriers')
@RequirePermissions(Permission.DELIVERIES_MANAGE, Permission.COURIER_CASH_READ)
export class AdminCourierDirectoryController {
  constructor(private readonly directory: CourierDirectoryService) {}

  @Get()
  @ApiOperation({ summary: 'Search and filter couriers (25 a page, phones masked)' })
  @ApiEnvelopedResponse(CourierDirectoryPageDto)
  list(@Query() query: CourierDirectoryQueryDto) {
    return this.directory.list({
      ...query,
      online: flag(query.online),
      suspended: flag(query.suspended),
      cashOverLimit: flag(query.cashOverLimit),
    });
  }

  @Get('options')
  @ApiOperation({ summary: 'Markets and cities for the directory filters' })
  @ApiEnvelopedResponse(CourierDirectoryOptionsDto)
  options() {
    return this.directory.options();
  }

  @Get(':courierId')
  @ApiOperation({
    summary: 'One courier with current and recent deliveries and incidents (audited)',
  })
  @ApiEnvelopedResponse(CourierDirectoryProfileDto)
  profile(
    @CurrentPrincipal() p: Principal,
    @Param('courierId', new ParseUUIDPipe()) courierId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.directory.profile(courierId, {
      userId: p.userId,
      requestId: ctx.requestId ?? null,
    });
  }
}
