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
import { CustomerDirectoryService } from '../application/customer-directory.service.js';

const BOOL = ['true', 'false'] as const;
const flag = (value?: string) => (value === undefined ? undefined : value === 'true');

export class CustomerDirectoryQueryDto {
  @ApiPropertyOptional({ description: 'Name, email, or at least the last 4 digits of the phone' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  q?: string;
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Has ordered in the market or saved an address in it',
  })
  @IsOptional()
  @IsUUID()
  marketId?: string;
  @ApiPropertyOptional({ enum: BOOL }) @IsOptional() @IsIn(BOOL) phoneVerified?: string;
  @ApiPropertyOptional({ enum: BOOL, description: 'Blocked from new cash orders (D-021)' })
  @IsOptional()
  @IsIn(BOOL)
  cashBlocked?: string;
  @ApiPropertyOptional({ enum: BOOL }) @IsOptional() @IsIn(BOOL) suspended?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cursor?: string;
}

class CustomerMarketDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}

export class CustomerDirectoryOptionsDto {
  @ApiProperty({ type: [CustomerMarketDto] }) markets!: CustomerMarketDto[];
}

export class CustomerDirectoryRowDto {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ type: String, nullable: true, example: '*********4567' })
  phoneMasked!: string | null;
  @ApiProperty({ type: String, nullable: true, example: 's***@example.test' })
  emailMasked!: string | null;
  @ApiProperty() phoneVerified!: boolean;
  @ApiProperty() suspended!: boolean;
  @ApiProperty() cashBlocked!: boolean;
  @ApiProperty() createdAt!: Date;
}

export class CustomerDirectoryPageDto {
  @ApiProperty({ type: [CustomerDirectoryRowDto] }) items!: CustomerDirectoryRowDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as `cursor` for the next page; a page may be short while this is set',
  })
  nextCursor!: string | null;
}

class CustomerOrderRowDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907', description: 'The reference people read out' })
  orderNumber!: string;
  @ApiProperty() status!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty() paymentMethod!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'integer' }) currencyExponent!: number;
  @ApiProperty({ example: '250000' }) payableMinor!: string;
  @ApiProperty() createdAt!: Date;
}

class CustomerSavedAddressDto {
  @ApiProperty({ format: 'uuid' }) addressId!: string;
  @ApiProperty() label!: string;
  @ApiProperty() line!: string;
  @ApiProperty({ type: String, nullable: true }) marketId!: string | null;
  @ApiProperty() isDefault!: boolean;
}

class CustomerCashLiftDto {
  @ApiProperty({ format: 'uuid' }) liftedBy!: string;
  @ApiProperty() liftedByName!: string;
  @ApiProperty() reason!: string;
  @ApiProperty() createdAt!: Date;
}

export class CustomerDirectoryProfileDto {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty() phoneVerified!: boolean;
  @ApiProperty() suspended!: boolean;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: [CustomerOrderRowDto] }) recentOrders!: CustomerOrderRowDto[];
  @ApiProperty({ type: [CustomerSavedAddressDto] }) addresses!: CustomerSavedAddressDto[];
  @ApiProperty({ type: [CustomerCashLiftDto] }) cashBlockLifts!: CustomerCashLiftDto[];
}

/**
 * Customer directory (T-WEB-006). Read-only. Contact details, the account status and the no-show
 * count come from the existing account and cash-block endpoints.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/directory/customers')
export class AdminCustomerDirectoryController {
  constructor(private readonly directory: CustomerDirectoryService) {}

  @Get()
  @RequirePermissions(Permission.USERS_READ)
  @ApiOperation({ summary: 'Search and filter customers (25 a page, contacts masked)' })
  @ApiEnvelopedResponse(CustomerDirectoryPageDto)
  list(@Query() query: CustomerDirectoryQueryDto) {
    return this.directory.list({
      ...query,
      phoneVerified: flag(query.phoneVerified),
      cashBlocked: flag(query.cashBlocked),
      suspended: flag(query.suspended),
    });
  }

  @Get('options')
  @RequirePermissions(Permission.USERS_READ)
  @ApiOperation({ summary: 'Markets for the directory filter' })
  @ApiEnvelopedResponse(CustomerDirectoryOptionsDto)
  options() {
    return this.directory.options();
  }

  @Get(':customerId')
  @RequirePermissions(Permission.USERS_READ, Permission.ORDERS_READ)
  @ApiOperation({ summary: 'Recent orders, saved addresses and block lifts (audited)' })
  @ApiEnvelopedResponse(CustomerDirectoryProfileDto)
  profile(
    @CurrentPrincipal() p: Principal,
    @Param('customerId', new ParseUUIDPipe()) customerId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.directory.profile(customerId, {
      userId: p.userId,
      requestId: ctx.requestId ?? null,
    });
  }
}
