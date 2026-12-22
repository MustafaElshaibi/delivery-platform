import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateIf,
} from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
  RequireRecentAuth,
} from '../../identity/identity.public.js';
import { CommunicationsAdminService } from '../application/communications-admin.service.js';

const CHANNELS = ['SMS', 'EMAIL'] as const;
const PROVIDER_CHANNELS = ['SMS', 'EMAIL', 'WHATSAPP'] as const;

class AdapterDto {
  @ApiProperty() key!: string;
  @ApiProperty({ enum: PROVIDER_CHANNELS, isArray: true }) channels!: string[];
  @ApiProperty({ type: [String] }) credentialFields!: string[];
  @ApiProperty({ type: [String] }) optionalCredentialFields!: string[];
}

class HealthDto {
  @ApiProperty({ enum: ['NO_DATA', 'HEALTHY', 'DEGRADED', 'FAILING'] }) status!: string;
  @ApiProperty() attempts!: number;
  @ApiProperty() accepted!: number;
  @ApiProperty() rejected!: number;
  @ApiProperty() retryable!: number;
  @ApiProperty() unknown!: number;
  @ApiProperty({ description: 'Of accepted, confirmed delivered by a receipt' })
  delivered!: number;
  @ApiProperty({ description: 'Of accepted, reported not delivered by a receipt' })
  deliveryFailed!: number;
  @ApiProperty({ description: 'Of accepted, with no final receipt (yet, or ever)' })
  noReceipt!: number;
  @ApiProperty({ type: Number, nullable: true }) latencyP50Ms!: number | null;
  @ApiProperty({ type: Number, nullable: true }) latencyP95Ms!: number | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) lastAttemptAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) lastErrorClass!: string | null;
}

class OperatorDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() country!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ type: [String] }) prefixes!: string[];
}

class RoutingMarketDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}

class CostAmountDto {
  @ApiProperty({ type: String, nullable: true, description: 'Null: the provider names none' })
  currency!: string | null;
  @ApiProperty({ description: 'Exact decimal string, signed as the provider reports it' })
  amount!: string;
  @ApiProperty() messages!: number;
}

class CostDto {
  @ApiProperty({ type: CostAmountDto, isArray: true }) amounts!: CostAmountDto[];
  @ApiProperty({ description: 'Messages with no reported price: unknown, not free' })
  unpriced!: number;
}

class ProviderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() adapter!: string;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() hasCredentials!: boolean;
  @ApiProperty({ type: HealthDto }) health!: HealthDto;
  @ApiProperty({ type: CostDto }) cost!: CostDto;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Where the provider reports delivery; null without receipts',
  })
  receiptUrl!: string | null;
}

class RouteDto {
  @ApiProperty({ enum: CHANNELS }) channel!: string;
  @ApiProperty({ type: String, nullable: true }) country!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) marketId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) operatorId!: string | null;
  @ApiProperty() priority!: number;
  @ApiProperty({ format: 'uuid' }) providerId!: string;
  @ApiProperty() providerCode!: string;
}

export class CommunicationsOverviewDto {
  @ApiProperty({ type: AdapterDto, isArray: true }) adapters!: AdapterDto[];
  @ApiProperty() canStoreCredentials!: boolean;
  @ApiProperty({ type: ProviderDto, isArray: true }) providers!: ProviderDto[];
  @ApiProperty({ type: RouteDto, isArray: true }) routes!: RouteDto[];
  @ApiProperty({ type: OperatorDto, isArray: true }) operators!: OperatorDto[];
  @ApiProperty({ type: RoutingMarketDto, isArray: true }) markets!: RoutingMarketDto[];
  @ApiProperty() healthWindowHours!: number;
}

const CREDENTIALS = {
  type: 'object',
  additionalProperties: { type: 'string' },
  description: 'Write-only. Exactly the adapter’s credential fields.',
} as const;

export class CreateProviderDto {
  @ApiProperty({ example: 'twilio-main' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{1,39}$/)
  code!: string;

  @ApiProperty({ example: 'twilio' })
  @IsString()
  adapter!: string;

  @ApiPropertyOptional(CREDENTIALS)
  @IsOptional()
  @IsObject()
  credentials?: Record<string, unknown>;
}

export class UpdateProviderDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional(CREDENTIALS)
  @IsOptional()
  @IsObject()
  credentials?: Record<string, unknown>;
}

export class SetRoutesDto {
  @ApiProperty({ enum: CHANNELS })
  @IsIn(CHANNELS)
  channel!: 'SMS' | 'EMAIL';

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'At most one of country, marketId, operatorId; none: the default chain',
  })
  @ValidateIf((_, v) => v !== null)
  @Matches(/^[A-Z]{2}$/)
  country!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  marketId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  operatorId?: string | null;

  @ApiProperty({ type: [String], description: 'In order of preference; empty removes the chain' })
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  providerIds!: string[];
}

export class CreateOperatorDto {
  @ApiProperty({ example: 'YE' })
  @Matches(/^[A-Z]{2}$/)
  country!: string;

  @ApiProperty({ example: 'operator-a' })
  @Matches(/^[a-z0-9][a-z0-9-]{1,39}$/)
  code!: string;

  @ApiProperty({ type: [String], description: 'Starts of the national number, digits only' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ArrayUnique()
  @Matches(/^[0-9]{1,8}$/, { each: true })
  prefixes!: string[];
}

export class TestSendDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  providerId!: string;

  @ApiProperty({ description: 'International form, starting with +. Never stored or logged.' })
  @IsString()
  @Matches(/^\+[0-9 ]{6,20}$/)
  phone!: string;
}

export class TestSendResultDto {
  @ApiProperty({ enum: ['ACCEPTED', 'REJECTED', 'RETRYABLE', 'UNKNOWN'] }) outcome!: string;
  @ApiProperty({ type: String, nullable: true }) errorClass!: string | null;
  @ApiProperty() latencyMs!: number;
}

const actor = (principal: Principal, ctx: RequestContext) => ({
  userId: principal.userId,
  requestId: ctx.requestId,
});

/**
 * SMS and email providers and their fallback chains (D-019, ADR-0026). SUPER_ADMIN only. Changes
 * need a recent proof of identity (T-AUTH-020, ADR-0027).
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422, 429)
@Controller('admin/communications')
@RequirePermissions(Permission.COMMUNICATIONS_MANAGE)
export class AdminCommunicationsController {
  constructor(private readonly admin: CommunicationsAdminService) {}

  @Get()
  @ApiOperation({ summary: 'Adapters, providers (without credentials) and routes' })
  @ApiEnvelopedResponse(CommunicationsOverviewDto)
  overview() {
    return this.admin.overview();
  }

  @RequireRecentAuth()
  @Post('providers')
  @ApiOperation({ summary: 'Add a provider (disabled until enabled)' })
  @ApiEnvelopedResponse(CommunicationsOverviewDto, { status: 201 })
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateProviderDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.admin.create(actor(principal, ctx), body);
  }

  @RequireRecentAuth()
  @Patch('providers/:id')
  @ApiOperation({ summary: 'Enable, disable or replace the credentials of a provider' })
  @ApiEnvelopedResponse(CommunicationsOverviewDto)
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateProviderDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.admin.update(actor(principal, ctx), id, body);
  }

  @RequireRecentAuth()
  @Put('routes')
  @ApiOperation({ summary: 'Replace one fallback chain' })
  @ApiEnvelopedResponse(CommunicationsOverviewDto)
  setRoutes(
    @CurrentPrincipal() principal: Principal,
    @Body() body: SetRoutesDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.admin.setRoutes(actor(principal, ctx), {
      ...body,
      marketId: body.marketId ?? null,
      operatorId: body.operatorId ?? null,
    });
  }

  @RequireRecentAuth()
  @Post('operators')
  @ApiOperation({ summary: 'Add a mobile operator, recognised by number prefixes' })
  @ApiEnvelopedResponse(CommunicationsOverviewDto, { status: 201 })
  createOperator(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateOperatorDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.admin.createOperator(actor(principal, ctx), body);
  }

  @RequireRecentAuth()
  @Delete('operators/:id')
  @ApiOperation({ summary: 'Remove a mobile operator and its chain' })
  @ApiEnvelopedResponse(CommunicationsOverviewDto)
  deleteOperator(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.admin.deleteOperator(actor(principal, ctx), id);
  }

  @RequireRecentAuth()
  @Post('test-send')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send a test code through one provider (5 per hour per admin)' })
  @ApiEnvelopedResponse(TestSendResultDto)
  testSend(
    @CurrentPrincipal() principal: Principal,
    @Body() body: TestSendDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.admin.testSend(actor(principal, ctx), body);
  }
}
