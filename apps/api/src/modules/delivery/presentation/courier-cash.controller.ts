import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { CourierCashService } from '../application/courier-cash.service.js';

class CashHandoverRowDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() amountMinor!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ format: 'uuid' }) receivedBy!: string;
  @ApiProperty() createdAt!: Date;
}

export class CourierCashDto {
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Collected on delivery, ever (minor units)' })
  collectedMinor!: string;
  @ApiProperty({ description: 'Handed in, ever' }) handedInMinor!: string;
  @ApiProperty({ description: 'Cash in hand' }) heldMinor!: string;
  @ApiProperty({ description: 'Expected cash of deliveries in progress' })
  activeExpectedMinor!: string;
  @ApiProperty({ description: 'held + in progress' }) exposureMinor!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Effective limit; null = none configured, so no cash deliveries',
  })
  limitMinor!: string | null;
  @ApiProperty({ type: String, enum: ['COURIER', 'MARKET'], nullable: true })
  limitSource!: string | null;
  @ApiProperty({ type: CashHandoverRowDto, isArray: true }) handovers!: CashHandoverRowDto[];
}

export class CashHandoverDto {
  @ApiProperty({ example: '500000', description: 'Minor units of the market currency' })
  @IsString()
  @Matches(/^[1-9][0-9]{0,15}$/)
  amountMinor!: string;
  @ApiPropertyOptional({ description: 'Receipt number or remark' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string;
}

/** A courier's cash custody (D-012): cash in hand, limit and handovers. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 422)
@Controller('admin/couriers/:courierId/cash')
export class AdminCourierCashController {
  constructor(private readonly cash: CourierCashService) {}

  @Get()
  @RequirePermissions(Permission.COURIER_CASH_READ)
  @ApiOperation({ summary: 'Cash in hand, deliveries in progress, effective limit, handovers' })
  @ApiEnvelopedResponse(CourierCashDto)
  view(@Param('courierId', new ParseUUIDPipe()) courierId: string) {
    return this.cash.view(courierId);
  }

  @Post('handovers')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_CASH_RECORD)
  @ApiOperation({
    summary: 'Record cash the courier handed in (never more than held; audited, append-only)',
  })
  @ApiEnvelopedResponse(CourierCashDto)
  handover(
    @CurrentPrincipal() principal: Principal,
    @Param('courierId', new ParseUUIDPipe()) courierId: string,
    @Body() body: CashHandoverDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cash.recordHandover(courierId, body, { principal, ctx });
  }
}
