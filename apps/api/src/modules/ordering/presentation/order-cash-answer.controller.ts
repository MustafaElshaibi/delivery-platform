import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';
import type { Response } from 'express';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { CASH_ANSWERS, type CashAnswerKind } from '../../payments/payments.public.js';
import { OrderCashAnswer } from '../application/order-cash-answer.js';
import { OrderDto } from './order.dto.js';

const MINOR = /^(0|[1-9][0-9]{0,15})$/;

export class CashAnswerBodyDto {
  @ApiProperty({
    enum: CASH_ANSWERS,
    description:
      'CORRECT (not offered when more than due was recorded), TIP or NOT_TIP (only then), WRONG',
  })
  @IsIn(CASH_ANSWERS)
  answer!: CashAnswerKind;
  @ApiProperty({
    example: '175000',
    description: 'The recorded amount your screen showed (409 CASH_ANSWER_AMOUNT_CHANGED)',
  })
  @Matches(MINOR)
  recordedMinor!: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'WRONG only: what you paid (may be 0)',
  })
  @IsOptional()
  @Matches(MINOR)
  customerAmountMinor?: string | null;
}

/** The customer's own answer about recorded cash. Another customer's order is 404. */
@ApiTags('orders')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('orders/:orderId/cash-answer')
@RequirePermissions(Permission.ORDERS_OWN)
export class OrderCashAnswerController {
  constructor(private readonly cashAnswer: OrderCashAnswer) {}

  @Post()
  @HttpCode(200)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: '8–128 chars; a retry replays the first result',
  })
  @ApiOperation({
    summary:
      'Say whether the recorded cash is right and what an extra was; once (409 CASH_ALREADY_ANSWERED, CASH_ANSWER_CLOSED, CASH_ANSWER_AMOUNT_CHANGED, CASH_ANSWER_NOT_AVAILABLE). Moves no money.',
  })
  @ApiEnvelopedResponse(OrderDto)
  async answer(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: CashAnswerBodyDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.cashAnswer.answer(p.userId, orderId, body, key ?? '');
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }
}
