import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { PayoutReadService } from '../application/payout-read.service.js';
import { SettlementReadService } from '../application/settlement-read.service.js';
import { PartyStatementWithPayoutsDto } from './payout.dto.js';
import { LinesQuery, PageQuery, PartyStatementPageDto } from './settlement.dto.js';

/** A courier's own earnings statements: the party is always the signed-in courier. */
@ApiTags('courier')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('courier/earnings/statements')
@RequirePermissions(Permission.COURIER_WORK)
export class CourierEarningStatementsController {
  constructor(
    private readonly reads: SettlementReadService,
    private readonly payouts: PayoutReadService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'CourierEarnings_list',
    summary: 'My earnings statements (approved onwards), newest first',
  })
  @ApiEnvelopedResponse(PartyStatementPageDto)
  list(@CurrentPrincipal() principal: Principal, @Query() query: PageQuery) {
    return this.reads.partyStatements('COURIER', principal.userId, query);
  }

  @Get(':statementId')
  @ApiOperation({
    operationId: 'CourierEarnings_detail',
    summary: 'One of my statements with a page of its lines',
  })
  @ApiEnvelopedResponse(PartyStatementWithPayoutsDto)
  async detail(
    @CurrentPrincipal() principal: Principal,
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @Query() query: LinesQuery,
  ) {
    const found = await this.reads.partyStatement('COURIER', principal.userId, statementId, query);
    return { ...found, payouts: await this.payouts.partyPayouts(statementId) };
  }
}
