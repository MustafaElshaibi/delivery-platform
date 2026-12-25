import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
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
import { CashHandInsService } from '../application/cash-hand-ins.service.js';
import {
  AttentionQuery,
  CashAttentionDto,
  CashReceiptDto,
  ReviewDisputeDto,
} from './cash-hand-in.dto.js';

/** Hand-in receipts, disputes and unanswered hand-ins for Finance (T-SETTLEMENT-009). */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin')
export class AdminCashHandInsController {
  constructor(private readonly handIns: CashHandInsService) {}

  @Get('couriers/:courierId/cash/handovers/:handoverId')
  @RequirePermissions(Permission.COURIER_CASH_READ)
  @ApiOperation({ summary: 'The receipt of one hand-in' })
  @ApiEnvelopedResponse(CashReceiptDto)
  receipt(
    @Param('courierId', new ParseUUIDPipe()) courierId: string,
    @Param('handoverId', new ParseUUIDPipe()) handoverId: string,
  ) {
    return this.handIns.receipt(courierId, handoverId);
  }

  @Get('cash-hand-ins/attention')
  @RequirePermissions(Permission.COURIER_CASH_READ)
  @ApiOperation({ summary: "A market's disputed and long-unanswered hand-ins" })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiEnvelopedResponse(CashAttentionDto)
  attention(@Query() q: AttentionQuery) {
    return this.handIns.attention(q.marketId);
  }

  @Post('cash-hand-ins/:id/review')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_CASH_RECORD)
  @RequireRecentAuth()
  @ApiOperation({
    summary: 'Mark a dispute reviewed (not by who recorded it; once; changes no money)',
  })
  @ApiEnvelopedResponse(CashReceiptDto)
  review(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ReviewDisputeDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.handIns.markReviewed(id, body.note, { principal, ctx });
  }
}
