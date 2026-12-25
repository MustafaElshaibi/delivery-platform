import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { DomainError } from '../../../common/errors/domain-error.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import {
  hasCapability,
  MembershipAccess,
  MerchantQueries,
} from '../../merchants/merchants.public.js';
import { type StoreAccount, StoreDebts } from '../application/store-debts.js';
import { AdminStoreAccountDto, MerchantStoreAccountDto } from './store-account.dto.js';

const amounts = (a: StoreAccount) => ({
  currency: a.currency,
  exponent: a.exponent,
  debtMinor: a.debtMinor.toString(),
  limitMinor: a.limitMinor?.toString() ?? null,
  warnAtPercent: a.warnAtPercent,
  state: a.state,
});

async function marketOf(merchants: MerchantQueries, merchantId: string): Promise<string> {
  const marketId = await merchants.merchantMarket(merchantId);
  if (!marketId) {
    throw new DomainError('NOT_FOUND', 'MERCHANT_NOT_FOUND', 'Merchant not found.');
  }
  return marketId;
}

@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/merchants/:merchantId/account')
@RequirePermissions(Permission.MERCHANTS_MANAGE)
export class AdminStoreAccountController {
  constructor(
    private readonly debts: StoreDebts,
    private readonly merchants: MerchantQueries,
  ) {}

  @Get()
  @ApiOperation({ summary: 'What a merchant owes against its debt limit (D-074)' })
  @ApiEnvelopedResponse(AdminStoreAccountDto)
  async account(@Param('merchantId', ParseUUIDPipe) merchantId: string) {
    const marketId = await marketOf(this.merchants, merchantId);
    const account = await this.debts.account({ merchantId, marketId });
    return {
      ...amounts(account),
      limitScope: account.limitScope,
      usesOwnCouriers: await this.merchants.usesOwnCouriers(merchantId),
    };
  }
}

/** Every member learns whether ordering is limited; amounts need `settlements.view`. */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('merchant/merchants/:merchantId/account')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class MerchantStoreAccountController {
  constructor(
    private readonly debts: StoreDebts,
    private readonly merchants: MerchantQueries,
    private readonly access: MembershipAccess,
  ) {}

  @Get()
  @ApiOperation({ summary: 'My merchant’s debt to the platform and its limit (D-074)' })
  @ApiEnvelopedResponse(MerchantStoreAccountDto)
  async account(
    @CurrentPrincipal() principal: Principal,
    @Param('merchantId', ParseUUIDPipe) merchantId: string,
  ) {
    const member = await this.access.forMerchant(principal, merchantId, 'merchant.view', {
      write: false,
    });
    const marketId = await marketOf(this.merchants, merchantId);
    const account = await this.debts.account({ merchantId, marketId });
    const usesOwnCouriers = await this.merchants.usesOwnCouriers(merchantId);
    return {
      orderingLimited: account.state === 'OVER' && usesOwnCouriers,
      usesOwnCouriers,
      account: hasCapability(member.role, 'settlements.view') ? amounts(account) : null,
    };
  }
}
