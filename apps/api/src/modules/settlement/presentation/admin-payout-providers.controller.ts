import { Body, Controller, Delete, Get, Param, Put } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsInt, IsString, Matches, Max, Min } from 'class-validator';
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
import {
  MAX_SECRET_OVERLAP_HOURS,
  PayoutProviderAccountService,
  WEBHOOK_SECRET_PATTERN,
} from '../application/payout-provider-account.service.js';

class PayoutProviderAccountDto {
  @ApiProperty() providerKey!: string;
  @ApiProperty({ description: "This server runs the provider's adapter" }) configured!: boolean;
  @ApiProperty({ enum: ['ACCOUNT', 'ENVIRONMENT'] }) secretSource!: string;
  @ApiProperty({ description: 'Send back as expectedVersion; 0 while nothing is stored' })
  version!: number;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) rotatedAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  previousSecretValidUntil!: string | null;
}
class PayoutProviderAccountsDto {
  @ApiProperty() canStoreCredentials!: boolean;
  @ApiProperty({ type: [PayoutProviderAccountDto] }) providers!: PayoutProviderAccountDto[];
}
class ExpectedVersionDto {
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) expectedVersion!: number;
}
class RotatePayoutSecretDto extends ExpectedVersionDto {
  @ApiProperty({ writeOnly: true, description: 'Write only; never returned.' })
  @IsString()
  @Matches(WEBHOOK_SECRET_PATTERN, { message: '16 to 256 printable characters without spaces' })
  webhookSigningSecret!: string;

  @ApiProperty({
    minimum: 0,
    maximum: MAX_SECRET_OVERLAP_HOURS,
    description: 'How long the replaced secret is still accepted; 0 stops it at once',
  })
  @IsInt()
  @Min(0)
  @Max(MAX_SECRET_OVERLAP_HOURS)
  overlapHours!: number;
}

const actor = (p: Principal, c: RequestContext) => ({
  userId: p.userId,
  requestId: c.requestId ?? undefined,
});

/**
 * Payout provider accounts. The same permissions and recent sign-in as payment provider
 * credentials (ADR-0033); no secret is ever read back.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/settlements/payout-providers')
export class AdminPayoutProvidersController {
  constructor(private readonly accounts: PayoutProviderAccountService) {}

  @Get()
  @RequirePermissions(Permission.PAYMENTS_PROVIDERS_READ)
  @ApiOperation({ summary: 'Payout providers and the state of their webhook secret' })
  @ApiEnvelopedResponse(PayoutProviderAccountsDto)
  overview() {
    return this.accounts.overview();
  }

  @Put(':providerKey/webhook-secret')
  @RequirePermissions(Permission.PAYMENTS_PROVIDERS_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Replace the webhook secret, keeping the old one for a while' })
  @ApiEnvelopedResponse(PayoutProviderAccountsDto)
  rotate(
    @CurrentPrincipal() p: Principal,
    @ReqContext() c: RequestContext,
    @Param('providerKey') providerKey: string,
    @Body() body: RotatePayoutSecretDto,
  ) {
    return this.accounts.rotate(actor(p, c), providerKey, body);
  }

  @Delete(':providerKey/previous-webhook-secret')
  @RequirePermissions(Permission.PAYMENTS_PROVIDERS_MANAGE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Stop accepting the replaced webhook secret now' })
  @ApiEnvelopedResponse(PayoutProviderAccountsDto)
  retirePrevious(
    @CurrentPrincipal() p: Principal,
    @ReqContext() c: RequestContext,
    @Param('providerKey') providerKey: string,
    @Body() body: ExpectedVersionDto,
  ) {
    return this.accounts.retirePrevious(actor(p, c), providerKey, body);
  }
}
