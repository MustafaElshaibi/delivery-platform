import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { DeliveryService } from '../../delivery/delivery.public.js';
import { MembershipAccess } from '../../merchants/merchants.public.js';
import { PayoutReadService } from '../application/payout-read.service.js';
import { SettlementReadService } from '../application/settlement-read.service.js';
import { MerchantStatementDetailDto } from './payout.dto.js';
import { LinesQuery, PageQuery, PartyStatementPageDto } from './settlement.dto.js';
import { OrderParties } from '../../ordering/ordering.public.js';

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
    private readonly payouts: PayoutReadService,
    private readonly deliveries: DeliveryService,
    private readonly orderRefs: OrderParties,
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
  @ApiOperation({
    summary: 'One statement of my merchant with a page of its lines',
    description:
      'Also the delivery fees that moved to the platform on the statement’s orders, when a store courier did not take them.',
  })
  @ApiEnvelopedResponse(MerchantStatementDetailDto)
  async detail(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', ParseUUIDPipe) merchantId: string,
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @Query() query: LinesQuery,
  ) {
    await this.authorize(principal, merchantId);
    const found = await this.reads.partyStatement('MERCHANT', merchantId, statementId, query);
    return {
      ...found,
      payouts: await this.payouts.partyPayouts(statementId),
      feeOwnershipChanges: await this.orderRefs.numbered(
        await this.deliveries.feeOwnershipChanges(
          merchantId,
          await this.reads.cashOrderIds(statementId),
        ),
      ),
    };
  }

  private authorize(principal: Principal, merchantId: string) {
    return this.access.forMerchant(principal, merchantId, 'settlements.view', {
      write: false,
    });
  }
}
