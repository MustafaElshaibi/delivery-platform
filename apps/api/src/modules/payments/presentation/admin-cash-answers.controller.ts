import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { CappedPageQuery } from '../../../platform/http/paging.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
  RequireRecentAuth,
} from '../../identity/identity.public.js';
import { CashAnswerService } from '../application/cash-answers.service.js';
import { CASH_ANSWERS, type CashAnswerKind } from '../domain/cash-answer.js';
import { OrderParties } from '../../ordering/ordering.public.js';

class CashAnswersQuery extends CappedPageQuery {
  @IsUUID() marketId!: string;
  @IsOptional() @IsIn(CASH_ANSWERS) answer?: CashAnswerKind;
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  reviewed?: boolean;
}

export class ReviewCashAnswerDto {
  @ApiProperty({ description: '3–500 characters: what was checked' })
  @IsString()
  @Length(3, 500)
  note!: string;
}

export class CashAnswerDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '48213907' }) orderNumber!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: CASH_ANSWERS }) answer!: string;
  @ApiProperty({ description: 'The order total in cash' }) dueMinor!: string;
  @ApiProperty({ description: 'What the courier recorded' }) recordedMinor!: string;
  @ApiProperty({ type: String, nullable: true, description: 'What the customer says (WRONG)' })
  customerAmountMinor!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'TIP only' })
  tipAmountMinor!: string | null;
  @ApiProperty() answeredAt!: Date;
  @ApiProperty({ format: 'uuid' }) courierId!: string;
  @ApiProperty() courierName!: string;
  @ApiProperty({ enum: ['PLATFORM', 'MERCHANT'], description: 'Whose cash it is' })
  custody!: string;
  @ApiProperty({ description: 'WRONG or NOT_TIP' }) needsReview!: boolean;
  @ApiProperty({ type: Date, nullable: true }) reviewedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) reviewedByName!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) reviewNote!: string | null;
}

/**
 * What customers said about recorded cash (T-PAY-CASH-005). Reading and marking reviewed use the
 * courier cash permissions; marking needs recent authentication. It changes no money.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin/cash-answers')
export class AdminCashAnswersController {
  constructor(
    private readonly answers: CashAnswerService,
    private readonly orderRefs: OrderParties,
  ) {}

  @Get()
  @RequirePermissions(Permission.COURIER_CASH_READ)
  @ApiOperation({
    summary:
      "Customers' cash answers of a market, newest first, paged (`meta.nextCursor`); reviewed=false lists those waiting",
  })
  @ApiQuery({ name: 'marketId', format: 'uuid' })
  @ApiQuery({ name: 'answer', required: false, enum: CASH_ANSWERS })
  @ApiQuery({ name: 'reviewed', required: false, type: Boolean })
  @ApiEnvelopedResponse(CashAnswerDto, { isArray: true, paged: true })
  async list(@Query() q: CashAnswersQuery) {
    return this.orderRefs.numberedPage(await this.answers.list(q));
  }

  @Post(':id/review')
  @HttpCode(200)
  @RequirePermissions(Permission.COURIER_CASH_RECORD)
  @RequireRecentAuth()
  @ApiOperation({
    summary:
      'Mark a disagreeing answer reviewed, once (409 CASH_ANSWER_ALREADY_REVIEWED); audited, moves no money',
  })
  @ApiEnvelopedResponse(CashAnswerDto)
  async review(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ReviewCashAnswerDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.orderRefs.one(await this.answers.review(id, body.note, { principal, ctx }));
  }
}
