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
import { ApiHeader, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { EvidenceLinkDto } from '../../../platform/http/evidence-link.dto.js';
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
import { ClaimDecisionsService } from '../application/claim-decisions.service.js';
import { CLAIM_STATUSES } from '../domain/claims.js';
import {
  ApproveClaimDecisionDto,
  ClaimsQuery,
  CourierReviewDecisionDto,
  CourierReviewInputDto,
  ProposeClaimDecisionDto,
  RejectClaimDecisionDto,
  ReplacementOutcomeDto,
  StaffClaimDto,
} from './claim.dto.js';

const IDEMPOTENCY = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};

/**
 * Deciding claims (T-PAYMENT-009). The decision needs two people and recent authentication; the
 * courier's review is a separate step, also two people, and charges nothing.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin')
export class AdminClaimsController {
  constructor(private readonly decisions: ClaimDecisionsService) {}

  @Get('claims')
  @RequirePermissions(Permission.PAYMENTS_READ)
  @ApiOperation({ summary: 'Item claims, newest first, paged (`meta.nextCursor`)' })
  @ApiQuery({ name: 'status', required: false, enum: CLAIM_STATUSES })
  @ApiEnvelopedResponse(StaffClaimDto, { isArray: true, paged: true })
  list(@Query() q: ClaimsQuery) {
    return this.decisions.list(q);
  }

  @Get('claims/:claimId')
  @RequirePermissions(Permission.PAYMENTS_READ)
  @ApiOperation({ summary: 'One claim with its answers, proposals and courier review' })
  @ApiEnvelopedResponse(StaffClaimDto)
  get(@Param('claimId', new ParseUUIDPipe()) claimId: string) {
    return this.decisions.get(claimId);
  }

  @Get('claims/:claimId/photo')
  @RequirePermissions(Permission.PAYMENTS_READ)
  @ApiOperation({ summary: "A short-lived link to the customer's photo (audited)" })
  @ApiEnvelopedResponse(EvidenceLinkDto)
  photo(
    @CurrentPrincipal() principal: Principal,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.decisions.photo(claimId, { principal, ctx });
  }

  @Post('claims/:claimId/proposals')
  @RequirePermissions(Permission.REFUNDS_PROPOSE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Propose a decision; the server computes the amounts (409 CLAIM_AWAITING_ANSWERS, REPLACEMENT_PENDING, NOTHING_TO_REFUND, GOODWILL_NOT_SET, GOODWILL_NOT_ALLOWED)',
  })
  @ApiEnvelopedResponse(StaffClaimDto, { status: 201 })
  async propose(
    @CurrentPrincipal() principal: Principal,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() body: ProposeClaimDecisionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.send(
      res,
      await this.decisions.propose(claimId, body, key ?? '', { principal, ctx }),
    );
  }

  @Post('claim-proposals/:proposalId/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({
    summary:
      'Approve a proposal of someone else: creates the cash refund and its entry (403 FOUR_EYES_REQUIRED; 409 CLAIM_AMOUNT_CHANGED, CASH_DELIVERY_NOT_IN_BOOKS; 422 CLAIM_REFUNDS_DISABLED)',
  })
  @ApiEnvelopedResponse(StaffClaimDto)
  async approve(
    @CurrentPrincipal() principal: Principal,
    @Param('proposalId', new ParseUUIDPipe()) proposalId: string,
    @Body() body: ApproveClaimDecisionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const actor = { principal, ctx };
    return this.send(
      res,
      await this.decisions.approve(proposalId, body.note ?? null, key ?? '', actor),
    );
  }

  @Post('claim-proposals/:proposalId/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Reject a proposal of someone else: the claim is open again' })
  @ApiEnvelopedResponse(StaffClaimDto)
  async reject(
    @CurrentPrincipal() principal: Principal,
    @Param('proposalId', new ParseUUIDPipe()) proposalId: string,
    @Body() body: RejectClaimDecisionDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const actor = { principal, ctx };
    return this.send(res, await this.decisions.reject(proposalId, body.note, key ?? '', actor));
  }

  @Post('claim-proposals/:proposalId/withdraw')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_PROPOSE)
  @RequireRecentAuth()
  @ApiHeader(IDEMPOTENCY)
  @ApiOperation({ summary: 'Withdraw my own proposal' })
  @ApiEnvelopedResponse(StaffClaimDto)
  async withdraw(
    @CurrentPrincipal() principal: Principal,
    @Param('proposalId', new ParseUUIDPipe()) proposalId: string,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const actor = { principal, ctx };
    return this.send(res, await this.decisions.withdraw(proposalId, key ?? '', actor));
  }

  @Post('claims/:claimId/replacement-outcome')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_PROPOSE)
  @ApiOperation({ summary: 'Record whether an accepted replacement arrived' })
  @ApiEnvelopedResponse(StaffClaimDto)
  replacementOutcome(
    @CurrentPrincipal() principal: Principal,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() body: ReplacementOutcomeDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.decisions.replacementOutcome(claimId, body, { principal, ctx });
  }

  @Post('claims/:claimId/courier-reviews')
  @RequirePermissions(Permission.DELIVERIES_MANAGE)
  @ApiOperation({
    summary:
      'Propose a finding about the courier; charges nothing (409 COURIER_REVIEW_NOT_APPLICABLE)',
  })
  @ApiEnvelopedResponse(StaffClaimDto, { status: 201 })
  proposeReview(
    @CurrentPrincipal() principal: Principal,
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() body: CourierReviewInputDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.decisions.proposeCourierReview(claimId, body, { principal, ctx });
  }

  @Post('claim-courier-reviews/:reviewId/confirm')
  @HttpCode(200)
  @RequirePermissions(Permission.DELIVERIES_MANAGE)
  @ApiOperation({ summary: "Confirm someone else's finding (403 FOUR_EYES_REQUIRED)" })
  @ApiEnvelopedResponse(StaffClaimDto)
  confirmReview(
    @CurrentPrincipal() principal: Principal,
    @Param('reviewId', new ParseUUIDPipe()) reviewId: string,
    @Body() body: CourierReviewDecisionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.decisions.decideCourierReview(reviewId, 'CONFIRMED', body.note ?? null, {
      principal,
      ctx,
    });
  }

  @Post('claim-courier-reviews/:reviewId/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.DELIVERIES_MANAGE)
  @ApiOperation({ summary: "Reject someone else's finding" })
  @ApiEnvelopedResponse(StaffClaimDto)
  rejectReview(
    @CurrentPrincipal() principal: Principal,
    @Param('reviewId', new ParseUUIDPipe()) reviewId: string,
    @Body() body: CourierReviewDecisionDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.decisions.decideCourierReview(reviewId, 'REJECTED', body.note ?? null, {
      principal,
      ctx,
    });
  }

  private send<T>(res: Response, result: { body: T; replayed: boolean }): T {
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }
}
