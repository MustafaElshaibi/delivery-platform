import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  ArrayMaxSize,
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

class AdapterDto {
  @ApiProperty() key!: string;
  @ApiProperty({ enum: CHANNELS, isArray: true }) channels!: string[];
  @ApiProperty({ type: [String] }) credentialFields!: string[];
}

class ProviderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() adapter!: string;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() hasCredentials!: boolean;
}

class RouteDto {
  @ApiProperty({ enum: CHANNELS }) channel!: string;
  @ApiProperty({ type: String, nullable: true }) country!: string | null;
  @ApiProperty() priority!: number;
  @ApiProperty({ format: 'uuid' }) providerId!: string;
  @ApiProperty() providerCode!: string;
}

export class CommunicationsOverviewDto {
  @ApiProperty({ type: AdapterDto, isArray: true }) adapters!: AdapterDto[];
  @ApiProperty() canStoreCredentials!: boolean;
  @ApiProperty({ type: ProviderDto, isArray: true }) providers!: ProviderDto[];
  @ApiProperty({ type: RouteDto, isArray: true }) routes!: RouteDto[];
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

  @ApiProperty({ type: String, nullable: true, description: 'null: the default chain' })
  @ValidateIf((_, v) => v !== null)
  @Matches(/^[A-Z]{2}$/)
  country!: string | null;

  @ApiProperty({ type: [String], description: 'In order of preference; empty removes the chain' })
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  providerIds!: string[];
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
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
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
    return this.admin.setRoutes(actor(principal, ctx), body);
  }
}
