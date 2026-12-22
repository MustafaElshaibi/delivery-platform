import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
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
import { CourierService } from '../application/courier.service.js';
import { MerchantCourierService } from '../application/merchant-courier.service.js';
import { CourierDto } from './courier.controllers.js';

const VEHICLES = ['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT'] as const;
const NOMINATION_STATUSES = ['PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED', 'EXPIRED'] as const;

export class NominateCourierDto {
  @ApiProperty({ example: '0771234567', description: 'The phone the person signs in with' })
  @IsString()
  @Length(5, 32)
  phone!: string;
  @ApiPropertyOptional({ description: 'ISO 3166-1 alpha-2 for a national number', example: 'YE' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  phoneCountry?: string;
  @ApiProperty({ description: 'Every branch of the merchant' })
  @IsBoolean()
  allBranches!: boolean;
  @ApiProperty({
    type: [String],
    format: 'uuid',
    description: 'The branches served; empty exactly when allBranches is true',
  })
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  storeIds!: string[];
  @ApiProperty({ enum: VEHICLES }) @IsIn(VEHICLES) vehicleType!: (typeof VEHICLES)[number];
}

export class EndCourierDto {
  @ApiProperty({ description: 'Recorded in the audit log' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class CourierNominationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: NOMINATION_STATUSES }) status!: string;
  @ApiProperty({ description: 'Masked until the person accepts' }) phone!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) courierId!: string | null;
  @ApiProperty({ type: String, nullable: true }) displayName!: string | null;
  @ApiProperty() allBranches!: boolean;
  @ApiProperty({ type: [String], format: 'uuid' }) storeIds!: string[];
  @ApiProperty({ enum: VEHICLES }) vehicleType!: string;
  @ApiProperty() expiresAt!: Date;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: Date, nullable: true }) respondedAt!: Date | null;
}

export class MerchantCourierDto {
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ enum: VEHICLES }) vehicleType!: string;
  @ApiProperty({ enum: ['APPLIED', 'APPROVED', 'REJECTED', 'SUSPENDED'] }) status!: string;
  @ApiProperty({ enum: ['OFFLINE', 'AVAILABLE'] }) availability!: string;
  @ApiProperty() allBranches!: boolean;
  @ApiProperty({ type: [String], format: 'uuid' }) storeIds!: string[];
  @ApiProperty() holdsDelivery!: boolean;
  @ApiProperty({ type: Date, nullable: true }) employmentEndedAt!: Date | null;
}

class NominationBranchDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

export class MyCourierNominationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) merchantId!: string;
  @ApiProperty() merchantName!: string;
  @ApiProperty() allBranches!: boolean;
  @ApiProperty({ type: [NominationBranchDto] }) branches!: NominationBranchDto[];
  @ApiProperty({ enum: VEHICLES }) vehicleType!: string;
  @ApiProperty() expiresAt!: Date;
  @ApiProperty() createdAt!: Date;
}

export class NominationDeclinedDto {
  @ApiProperty({ example: true }) ok!: boolean;
}

/**
 * The merchant's own couriers (D-014, D-022). `merchant.portal` only opens the door: membership,
 * the `couriers.manage` capability and branch scope are checked on every request.
 */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('merchant/merchants/:merchantId/couriers')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class MerchantCouriersController {
  constructor(private readonly couriers: MerchantCourierService) {}

  @Get()
  @ApiOperation({ summary: 'My couriers (in my branch scope)' })
  @ApiEnvelopedResponse(MerchantCourierDto, { isArray: true })
  list(
    @CurrentPrincipal() p: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
  ) {
    return this.couriers.couriers(p.userId, merchantId);
  }

  @Get('nominations')
  @ApiOperation({ summary: 'Courier nominations (newest first, 200)' })
  @ApiEnvelopedResponse(CourierNominationDto, { isArray: true })
  nominations(
    @CurrentPrincipal() p: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
  ) {
    return this.couriers.nominations(p.userId, merchantId);
  }

  @Post('nominations')
  @RequireRecentAuth()
  @ApiOperation({
    summary: 'Nominate a courier by phone',
    description:
      'The response is the same whether or not an account uses the number. The person accepts in their account.',
  })
  @ApiEnvelopedResponse(CourierNominationDto, { status: 201 })
  nominate(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Body() body: NominateCourierDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.couriers.nominate(merchantId, body, { principal, ctx });
  }

  @Post('nominations/:nominationId/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Withdraw a pending nomination' })
  @ApiEnvelopedResponse(CourierNominationDto)
  revoke(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Param('nominationId', new ParseUUIDPipe()) nominationId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.couriers.revoke(merchantId, nominationId, { principal, ctx });
  }

  @Post(':courierId/end')
  @HttpCode(200)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'End the employment (refused while the courier holds a delivery)' })
  @ApiEnvelopedResponse(MerchantCourierDto)
  end(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', new ParseUUIDPipe()) merchantId: string,
    @Param('courierId', new ParseUUIDPipe()) courierId: string,
    @Body() body: EndCourierDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.couriers.end(merchantId, courierId, body.reason, { principal, ctx });
  }
}

/** The nominated person (any signed-in account; matched by their verified phone). */
@ApiTags('couriers')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('courier/nominations')
export class CourierNominationsController {
  constructor(
    private readonly nominations: MerchantCourierService,
    private readonly couriers: CourierService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Courier nominations waiting for me' })
  @ApiEnvelopedResponse(MyCourierNominationDto, { isArray: true })
  mine(@CurrentPrincipal() p: Principal) {
    return this.nominations.mine(p.userId);
  }

  @Post(':nominationId/accept')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Accept: a merchant courier application that Operations decides',
  })
  @ApiEnvelopedResponse(CourierDto)
  async accept(
    @CurrentPrincipal() principal: Principal,
    @Param('nominationId', new ParseUUIDPipe()) nominationId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.nominations.accept(principal.userId, nominationId, { principal, ctx });
    return this.couriers.view(principal.userId);
  }

  @Post(':nominationId/decline')
  @HttpCode(200)
  @ApiOperation({ summary: 'Decline the nomination' })
  @ApiEnvelopedResponse(NominationDeclinedDto)
  async decline(
    @CurrentPrincipal() principal: Principal,
    @Param('nominationId', new ParseUUIDPipe()) nominationId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    await this.nominations.decline(principal.userId, nominationId, { principal, ctx });
    return { ok: true };
  }
}
