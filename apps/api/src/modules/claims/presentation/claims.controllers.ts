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
  Res,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { EvidenceLinkDto } from '../../../platform/http/evidence-link.dto.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { CappedPageQuery } from '../../../platform/http/paging.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { ClaimsService } from '../application/claims.service.js';
import {
  ClaimAnswerInputDto,
  CourierClaimDto,
  CustomerClaimDto,
  OfferReplacementDto,
  OpenClaimDto,
  OrderClaimsDto,
  ReplacementReceivedDto,
  ReplacementResponseDto,
  StoreClaimDto,
} from './claim.dto.js';

const IDEMPOTENCY = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};

/** The customer's claims about their own order. Another customer's order is 404. */
@ApiTags('orders')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('orders/:orderId/claims')
@RequirePermissions(Permission.ORDERS_OWN)
export class CustomerClaimsController {
  constructor(private readonly claims: ClaimsService) {}

  @Get()
  @ApiOperation({
    summary: 'Whether a wrong or missing item can be reported, what and until when, and my claims',
  })
  @ApiEnvelopedResponse(OrderClaimsDto)
  list(@CurrentPrincipal() p: Principal, @Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.claims.forOrder(p.userId, orderId);
  }

  @Post()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Report wrong or missing items of a delivered cash order, with a photo (409 CLAIM_NOT_OFFERED, CLAIM_NOT_DELIVERED, CLAIM_NOT_CASH, CLAIM_CASH_NOT_RECORDED, CLAIM_TOO_LATE, CLAIM_NOTHING_LEFT, ITEM_ALREADY_CLAIMED; 422 EVIDENCE_NOT_ATTACHABLE)',
  })
  @ApiEnvelopedResponse(CustomerClaimDto, { status: 201 })
  async open(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: OpenClaimDto,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.claims.open(p.userId, orderId, body, key ?? '');
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }

  @Post(':claimId/replacement-response')
  @HttpCode(200)
  @ApiOperation({ summary: 'Accept or decline getting the item instead of money' })
  @ApiEnvelopedResponse(CustomerClaimDto)
  respond(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() body: ReplacementResponseDto,
  ) {
    return this.claims.respondToReplacement(p.userId, orderId, claimId, body.accept);
  }

  @Post(':claimId/replacement-received')
  @HttpCode(200)
  @ApiOperation({ summary: 'Say whether the replacement arrived' })
  @ApiEnvelopedResponse(CustomerClaimDto)
  received(
    @CurrentPrincipal() p: Principal,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() body: ReplacementReceivedDto,
  ) {
    return this.claims.confirmReplacement(p.userId, orderId, claimId, body.received);
  }
}

/** A branch's claims, for members who handle its orders. No customer identity or address. */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('merchant/stores/:storeId/claims')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class MerchantClaimsController {
  constructor(private readonly claims: ClaimsService) {}

  @Get()
  @ApiOperation({ summary: "The branch's claims, newest first, paged (`meta.nextCursor`)" })
  @ApiEnvelopedResponse(StoreClaimDto, { isArray: true, paged: true })
  list(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Query() q: CappedPageQuery,
  ) {
    return this.claims.storeClaims(p, storeId, q);
  }

  @Get(':claimId/photo')
  @ApiOperation({ summary: "A short-lived link to the customer's photo" })
  @ApiEnvelopedResponse(EvidenceLinkDto)
  photo(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
  ) {
    return this.claims.storePhoto(p, storeId, claimId);
  }

  @Post(':claimId/answer')
  @HttpCode(200)
  @ApiOperation({ summary: "The store's answer, once (409 CLAIM_ALREADY_ANSWERED)" })
  @ApiEnvelopedResponse(StoreClaimDto)
  answer(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() body: ClaimAnswerInputDto,
  ) {
    return this.claims.storeAnswer(p, storeId, claimId, body);
  }

  @Post(':claimId/replacement')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Offer to send the item instead of a refund, once. Recorded only: no courier pay and no entry (409 REPLACEMENT_ALREADY_OFFERED)',
  })
  @ApiEnvelopedResponse(StoreClaimDto)
  offer(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() body: OfferReplacementDto,
  ) {
    return this.claims.offerReplacement(p, storeId, claimId, body.note ?? null);
  }

  @Post(':claimId/replacement/withdraw')
  @HttpCode(200)
  @ApiOperation({ summary: 'Withdraw the offer: the claim goes on to a decision' })
  @ApiEnvelopedResponse(StoreClaimDto)
  withdraw(
    @CurrentPrincipal() p: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
  ) {
    return this.claims.withdrawReplacement(p, storeId, claimId);
  }
}

/** Claims about deliveries whose cash I collected: the items only. */
@ApiTags('couriers')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('courier/claims')
@RequirePermissions(Permission.COURIER_WORK)
export class CourierClaimsController {
  constructor(private readonly claims: ClaimsService) {}

  @Get()
  @ApiOperation({ summary: 'Claims about my deliveries, newest first, paged (`meta.nextCursor`)' })
  @ApiEnvelopedResponse(CourierClaimDto, { isArray: true, paged: true })
  list(@CurrentPrincipal() p: Principal, @Query() q: CappedPageQuery) {
    return this.claims.courierClaims(p.userId, q);
  }

  @Post(':claimId/answer')
  @HttpCode(200)
  @ApiOperation({ summary: 'My answer, once. Nothing is ever charged to me automatically' })
  @ApiEnvelopedResponse(CourierClaimDto)
  answer(
    @CurrentPrincipal() p: Principal,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() body: ClaimAnswerInputDto,
  ) {
    return this.claims.courierAnswer(p.userId, claimId, body);
  }
}
