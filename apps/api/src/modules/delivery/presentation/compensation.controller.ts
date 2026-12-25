import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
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
import { CompensationService } from '../application/compensation.service.js';

const BENEFICIARIES = ['COURIER', 'MERCHANT'] as const;
const STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED'] as const;

export class ProposeCompensationDto {
  @ApiProperty({
    enum: BENEFICIARIES,
    description: 'The courier of the delivery or the merchant of its branch',
  })
  @IsIn(BENEFICIARIES)
  beneficiary!: (typeof BENEFICIARIES)[number];
  @ApiProperty({ example: '50000', description: 'Minor units of the market currency' })
  @IsString()
  @Matches(/^[1-9][0-9]{0,15}$/)
  amountMinor!: string;
  @ApiProperty({ description: '3–500 characters' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class DecideCompensationDto {
  @ApiPropertyOptional({ description: 'Kept with the decision and in the audit log' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string;
}

class CompensationQuery {
  @IsOptional()
  @IsIn(STATUSES)
  status?: (typeof STATUSES)[number];
}

export class CompensationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) incidentId!: string;
  @ApiProperty({ enum: BENEFICIARIES }) beneficiary!: string;
  @ApiProperty({ format: 'uuid', description: 'Courier user id or merchant id' })
  beneficiaryId!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({ format: 'uuid' }) proposedBy!: string;
  @ApiProperty() proposedAt!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) decidedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) decidedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote!: string | null;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty() currencyExponent!: number;
}

export class CompensationCandidateDto {
  @ApiProperty({ format: 'uuid' }) incidentId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty() storeName!: string;
  @ApiProperty() cause!: string;
  @ApiProperty() responsibleParty!: string;
  @ApiProperty() resolvedAt!: Date;
  @ApiProperty() hasCourier!: boolean;
  @ApiProperty() currency!: string;
  @ApiProperty() currencyExponent!: number;
}

/** Compensation for failed deliveries (T-DELIVERY-014): proposed and decided by different people. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin')
export class AdminCompensationController {
  constructor(private readonly compensation: CompensationService) {}

  @Get('compensation-proposals')
  @RequirePermissions(Permission.COMPENSATION_READ)
  @ApiOperation({ summary: 'Compensation proposals (newest first, at most 200)' })
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiEnvelopedResponse(CompensationDto, { isArray: true })
  list(@Query() q: CompensationQuery) {
    return this.compensation.list(q.status);
  }

  @Get('compensation-candidates')
  @RequirePermissions(Permission.COMPENSATION_READ)
  @ApiOperation({ summary: 'Reviewed incidents compensation can be proposed for (200)' })
  @ApiEnvelopedResponse(CompensationCandidateDto, { isArray: true })
  candidates() {
    return this.compensation.candidates();
  }

  @Post('delivery-incidents/:incidentId/compensation-proposals')
  @RequirePermissions(Permission.COMPENSATION_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Propose compensation for a resolved incident (nothing is paid)' })
  @ApiEnvelopedResponse(CompensationDto, { status: 201 })
  propose(
    @CurrentPrincipal() principal: Principal,
    @Param('incidentId', new ParseUUIDPipe()) incidentId: string,
    @Body() body: ProposeCompensationDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.compensation.propose(incidentId, body, { principal, ctx });
  }

  @Post('compensation-proposals/:id/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.COMPENSATION_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({
    summary: 'Approve (not the proposer). Records the decision; no payment or ledger posting yet',
  })
  @ApiEnvelopedResponse(CompensationDto)
  approve(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: DecideCompensationDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.compensation.decide(id, 'APPROVED', body.note, { principal, ctx });
  }

  @Post('compensation-proposals/:id/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.COMPENSATION_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Reject (not the proposer)' })
  @ApiEnvelopedResponse(CompensationDto)
  reject(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: DecideCompensationDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.compensation.decide(id, 'REJECTED', body.note, { principal, ctx });
  }
}
