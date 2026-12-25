import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { CAPPED_PAGE_SIZE } from '../../../platform/http/paging.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { CashHandInsService } from '../application/cash-hand-ins.service.js';
import { AnswerHandInDto, HandInDto, HandInPageQuery, MyCashDto } from './cash-hand-in.dto.js';

/** The signed-in courier's own cash (T-SETTLEMENT-009): never another courier's. */
@ApiTags('couriers')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('courier/cash')
@RequirePermissions(Permission.COURIER_WORK)
export class CourierMyCashController {
  constructor(private readonly handIns: CashHandInsService) {}

  @Get()
  @ApiOperation({
    summary: 'Cash I hold order by order, open shortages and hand-ins waiting for my answer',
  })
  @ApiEnvelopedResponse(MyCashDto)
  mine(@CurrentPrincipal() p: Principal) {
    return this.handIns.mine(p.userId);
  }

  @Get('hand-ins')
  @ApiOperation({ summary: 'My hand-ins, newest first' })
  @ApiEnvelopedResponse(HandInDto, { isArray: true, paged: true })
  list(@CurrentPrincipal() p: Principal, @Query() q: HandInPageQuery) {
    return this.handIns.myHandIns(p.userId, q.limit ?? CAPPED_PAGE_SIZE, q.cursor);
  }

  @Post('hand-ins/:id/answer')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '8–128 chars' })
  @ApiOperation({ summary: 'Confirm or dispute a hand-in (one answer, never changed)' })
  @ApiEnvelopedResponse(HandInDto)
  answer(
    @CurrentPrincipal() p: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: AnswerHandInDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.handIns.answer(p.userId, id, body, key ?? '', ctx);
  }
}
