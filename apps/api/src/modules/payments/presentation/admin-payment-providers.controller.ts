import {
  Body,
  Controller,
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
import { PaymentRegistryService } from '../application/payment-registry.service.js';

const MODES = ['SANDBOX', 'PRODUCTION'] as const;
const STATUSES = ['NOT_CONFIGURED', 'PENDING', 'HEALTHY', 'FAILING'] as const;
const HEALTH = ['UNTESTED', 'HEALTHY', 'FAILING'] as const;
const CONNECTION_RESULTS = [
  'OK',
  'CREDENTIALS_MISSING',
  'CREDENTIALS_REFUSED',
  'UNAVAILABLE',
] as const;
class PaymentCapabilitiesDto {
  @ApiProperty() initiate!: boolean;
  @ApiProperty() authorize!: boolean;
  @ApiProperty() capture!: boolean;
  @ApiProperty() status!: boolean;
  @ApiProperty() void!: boolean;
  @ApiProperty() refundFull!: boolean;
  @ApiProperty() refundPartial!: boolean;
  @ApiProperty() verifyWebhook!: boolean;
  @ApiProperty() reconcile!: boolean;
  @ApiProperty() settlementInfo!: boolean;
  @ApiProperty() reportsFee!: boolean;
}
class PaymentAdapterDto {
  @ApiProperty() key!: string;
  @ApiProperty() developmentOnly!: boolean;
  @ApiProperty({ type: PaymentCapabilitiesDto }) capabilities!: PaymentCapabilitiesDto;
}
class PaymentProviderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() providerKey!: string;
  @ApiProperty({ enum: MODES }) mode!: string;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() hasCredentials!: boolean;
  @ApiProperty() healthStatus!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) lastTestAt!: string | null;
  @ApiProperty() webhookStatus!: string;
  @ApiProperty() reconciliationStatus!: string;
}
class PaymentRouteDto {
  @ApiProperty({ format: 'uuid' }) providerId!: string;
  @ApiProperty() method!: string;
  @ApiProperty({ type: String, nullable: true }) country!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) marketId!: string | null;
  @ApiProperty({ type: String, nullable: true }) currency!: string | null;
  @ApiProperty() priority!: number;
}
class PaymentOverviewDto {
  @ApiProperty({ type: [PaymentAdapterDto] }) adapters!: PaymentAdapterDto[];
  @ApiProperty() canStoreCredentials!: boolean;
  @ApiProperty({ type: [PaymentProviderDto] }) providers!: PaymentProviderDto[];
  @ApiProperty({ type: [PaymentRouteDto] }) routes!: PaymentRouteDto[];
}
class PaymentCreateDto {
  @ApiProperty() @IsString() providerKey!: string;
  @ApiProperty({ enum: MODES }) @IsIn(MODES) mode!: 'SANDBOX' | 'PRODUCTION';
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'Write only; never returned.',
  })
  @IsOptional()
  @IsObject()
  credentials?: Record<string, unknown>;
}
class PaymentUpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'Write only; never returned.',
  })
  @IsOptional()
  @IsObject()
  credentials?: Record<string, unknown>;
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) webhookStatus?: string;
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  reconciliationStatus?: string;
}
class PaymentRoutesDto {
  @ApiProperty({ example: 'CARD' }) @Matches(/^[A-Z][A-Z_]{1,31}$/) method!: string;
  @ApiProperty({ type: String, nullable: true })
  @ValidateIf((_, v) => v !== null)
  @Matches(/^[A-Z]{2}$/)
  country!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) @IsOptional() @IsUUID() marketId!:
    string | null;
  @ApiProperty({ type: String, nullable: true }) @IsOptional() @Matches(/^[A-Z]{3}$/) currency!:
    string | null;
  @ApiProperty({ type: [String], description: 'Ordered provider IDs; empty removes this scope.' })
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  providerIds!: string[];
}
class PaymentTestResultDto {
  @ApiProperty({ enum: HEALTH }) status!: string;
  @ApiProperty({
    enum: CONNECTION_RESULTS,
    description: 'Why. UNAVAILABLE says nothing about the saved credentials.',
  })
  result!: string;
}
const actor = (p: Principal, c: RequestContext) => ({ userId: p.userId, requestId: c.requestId });

@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422, 429)
@Controller('admin/payment-providers')
export class AdminPaymentProvidersController {
  constructor(private readonly registry: PaymentRegistryService) {}
  @Get()
  @RequirePermissions(Permission.PAYMENTS_PROVIDERS_READ)
  @ApiOperation({ summary: 'Payment adapters, configurations and method routes; no credentials' })
  @ApiEnvelopedResponse(PaymentOverviewDto)
  overview() {
    return this.registry.overview();
  }

  @Post()
  @RequirePermissions(Permission.PAYMENTS_PROVIDERS_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Create a disabled payment provider configuration' })
  @ApiEnvelopedResponse(PaymentOverviewDto, { status: 201 })
  create(
    @CurrentPrincipal() p: Principal,
    @ReqContext() c: RequestContext,
    @Body() body: PaymentCreateDto,
  ) {
    return this.registry.create(actor(p, c), body);
  }

  @Patch(':id')
  @RequirePermissions(Permission.PAYMENTS_PROVIDERS_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Enable or update a payment provider configuration' })
  @ApiEnvelopedResponse(PaymentOverviewDto)
  update(
    @CurrentPrincipal() p: Principal,
    @ReqContext() c: RequestContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PaymentUpdateDto,
  ) {
    return this.registry.update(actor(p, c), id, body);
  }

  @Put('routes')
  @RequirePermissions(Permission.PAYMENTS_PROVIDERS_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Atomically replace a payment method provider chain in one scope' })
  @ApiEnvelopedResponse(PaymentOverviewDto)
  routes(
    @CurrentPrincipal() p: Principal,
    @ReqContext() c: RequestContext,
    @Body() body: PaymentRoutesDto,
  ) {
    return this.registry.setRoutes(actor(p, c), body);
  }

  @Post(':id/test-connection')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYMENTS_PROVIDERS_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Rate limited, audited provider connection test' })
  @ApiEnvelopedResponse(PaymentTestResultDto)
  test(
    @CurrentPrincipal() p: Principal,
    @ReqContext() c: RequestContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.registry.testConnection(actor(p, c), id);
  }
}
