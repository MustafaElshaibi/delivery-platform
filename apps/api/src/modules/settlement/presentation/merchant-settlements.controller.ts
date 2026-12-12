import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { MembershipAccess } from '../../merchants/merchants.public.js';
import { SettlementReadService } from '../application/settlement-read.service.js';
import {
  LinesQuery,
  PageQuery,
  PartyStatementDetailDto,
  PartyStatementPageDto,
} from './settlement.dto.js';

/**
 * A merchant's own statements. Membership and the `settlements.view` capability (OWNER) are
 * checked on every request: not a member → 404.
 */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('merchant/merchants/:merchantId/settlements')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class MerchantSettlementsController {
  constructor(
    private readonly reads: SettlementReadService,
    private readonly access: MembershipAccess,
  ) {}

  @Get()
  @ApiOperation({ summary: 'My merchant statements (approved onwards), newest first' })
  @ApiEnvelopedResponse(PartyStatementPageDto)
  async list(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', ParseUUIDPipe) merchantId: string,
    @Query() query: PageQuery,
  ) {
    await this.authorize(principal, merchantId);
    return this.reads.partyStatements('MERCHANT', merchantId, query);
  }

  @Get(':statementId')
  @ApiOperation({ summary: 'One statement of my merchant with a page of its lines' })
  @ApiEnvelopedResponse(PartyStatementDetailDto)
  async detail(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', ParseUUIDPipe) merchantId: string,
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @Query() query: LinesQuery,
  ) {
    await this.authorize(principal, merchantId);
    return this.reads.partyStatement('MERCHANT', merchantId, statementId, query);
  }

  private authorize(principal: Principal, merchantId: string) {
    return this.access.forMerchant(principal.userId, merchantId, 'settlements.view', {
      write: false,
    });
  }
}
