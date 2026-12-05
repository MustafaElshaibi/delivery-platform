import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { CashBlockService } from '../application/cash-block.service.js';

class CashBlockLiftViewDto {
  @ApiProperty({ format: 'uuid' }) liftedBy!: string;
  @ApiProperty() reason!: string;
  @ApiProperty() createdAt!: Date;
}

export class CashBlockDto {
  @ApiProperty({ description: 'New cash orders are refused until staff lift the block' })
  blocked!: boolean;
  @ApiProperty({ description: 'Customer-caused failed deliveries that count now' })
  noShows!: number;
  @ApiProperty() threshold!: number;
  @ApiProperty() windowDays!: number;
  @ApiProperty({ type: CashBlockLiftViewDto, nullable: true })
  lastLift!: CashBlockLiftViewDto | null;
}

export class LiftCashBlockDto {
  @ApiProperty({ description: 'What the review found (recorded and audited)' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

/** The no-show review of cash orders (D-021, T-ORDER-009). */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/customers/:customerId/cash-block')
export class AdminCashBlockController {
  constructor(private readonly blocks: CashBlockService) {}

  @Get()
  @RequirePermissions(Permission.USERS_READ)
  @ApiOperation({ summary: 'Whether a customer is blocked from new cash orders, and why' })
  @ApiEnvelopedResponse(CashBlockDto)
  view(@Param('customerId', ParseUUIDPipe) customerId: string) {
    return this.blocks.view(customerId);
  }

  @Post('lift')
  @HttpCode(200)
  @RequirePermissions(Permission.CASH_BLOCK_LIFT)
  @ApiOperation({ summary: 'Lift the block after review (Operations), with a reason' })
  @ApiEnvelopedResponse(CashBlockDto)
  lift(
    @CurrentPrincipal() principal: Principal,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() body: LiftCashBlockDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.blocks.lift({ principal, ctx }, customerId, body.reason);
  }
}
