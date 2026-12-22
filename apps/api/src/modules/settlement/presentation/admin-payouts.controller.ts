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
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { ApiError } from '../../../platform/http/api-error.js';
import { ErrorCode } from '../../../platform/http/error-codes.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
  RequireRecentAuth,
} from '../../identity/identity.public.js';
import { CollectionService } from '../application/collection.service.js';
import { PayoutDestinationService } from '../application/payout-destination.service.js';
import { PayoutProviderService } from '../application/payout-provider.service.js';
import { PayoutReadService } from '../application/payout-read.service.js';
import { PayoutReconciliationService } from '../application/payout-reconciliation.service.js';
import { PayoutReturnService } from '../application/payout-return.service.js';
import { PayoutService, type StepResult } from '../application/payout.service.js';
import type { Actor } from '../application/settlement-actor.js';
import {
  ApprovePayoutDto,
  CloseReasonDto,
  CollectionDto,
  CollectionPageDto,
  CollectionsQuery,
  DestinationDto,
  DestinationPageDto,
  DestinationsQuery,
  FailPayoutDto,
  NotFoundProposalDto,
  PayoutDto,
  PayoutOutcomeDto,
  PayoutPageDto,
  PayoutReasonDto,
  PayoutsQuery,
  PayoutStepDto,
  PreparePayoutDto,
  ProposeDestinationDto,
  ProposeReturnDto,
  RecordCollectionDto,
  RecordFeeDto,
  SendPayoutDto,
} from './payout.dto.js';
import { EvidenceLinkDto } from '../../../platform/http/evidence-link.dto.js';

const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;
const HEADER = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};

/** Who acts, under which key, on what: one mutation, run at most once. */
interface Mutation {
  actor: Actor;
  operation: string;
  key: string | undefined;
  body: unknown;
}

const actorOf = (principal: Principal, context: RequestContext): Actor => ({
  userId: principal.userId,
  requestId: context.requestId ?? undefined,
});

/**
 * Finance's manual payouts, payout destinations and collections (settlement-lifecycle §5). Reads
 * need `settlements.read`; every write needs its own permission, a recent sign-in and an
 * Idempotency-Key. The person is checked again for every four-eyes step, whatever the role.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422, 503)
@Controller('admin/settlements')
@RequirePermissions(Permission.SETTLEMENTS_READ)
export class AdminPayoutsController {
  constructor(
    private readonly payouts: PayoutService,
    private readonly destinations: PayoutDestinationService,
    private readonly collections: CollectionService,
    private readonly provider: PayoutProviderService,
    private readonly reconciliation: PayoutReconciliationService,
    private readonly returns: PayoutReturnService,
    private readonly reads: PayoutReadService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private async once<T>(
    m: Mutation,
    status: number,
    work: (tx: TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!m.key || !KEY_PATTERN.test(m.key)) {
      throw new ApiError(400, ErrorCode.VALIDATION_FAILED, 'Invalid Idempotency-Key header.', [
        { field: 'Idempotency-Key', issue: 'must be 8-128 characters of [A-Za-z0-9_-:.]' },
      ]);
    }
    const result = await this.idempotency.execute<T>(
      {
        scope: `user:${m.actor.userId}`,
        operation: m.operation,
        key: m.key,
        requestHash: hashRequest(m.body),
      },
      async (tx) => ({ status, body: await work(tx) }),
      // Transitions wait on statement locks.
      { maxWait: 10_000, timeout: 60_000 },
    );
    return result.body;
  }

  /** A step that may find the terms changed: the cancellation commits, then it is reported. */
  private async step(
    m: Mutation,
    payoutId: string,
    work: (tx: TransactionClient) => Promise<StepResult | void>,
  ) {
    const result = await this.once(m, 200, async (tx) => ({
      materialChange: (await work(tx))?.materialChange === true,
    }));
    if (result.materialChange) {
      throw new DomainError(
        'CONFLICT',
        'PAYOUT_MATERIAL_CHANGE',
        'The destination changed: the payout was cancelled and its amount released.',
      );
    }
    return this.reads.payout(payoutId);
  }

  private mutation(
    path: string,
    principal: Principal,
    context: RequestContext,
    key: string | undefined,
    body: unknown,
  ): Mutation {
    const operation = `POST /api/v1/admin/settlements/${path}`;
    return { actor: actorOf(principal, context), operation, key, body };
  }

  // ── payouts ─────────────────────────────────────────────────────────────────

  @Get('payouts')
  @ApiOperation({ summary: 'Payouts, newest first' })
  @ApiEnvelopedResponse(PayoutPageDto)
  list(@Query() query: PayoutsQuery) {
    return this.reads.payouts(query);
  }

  @Get('payouts/:payoutId')
  @ApiOperation({ summary: 'One payout with its allocations, hash and version' })
  @ApiEnvelopedResponse(PayoutDto)
  get(@Param('payoutId', ParseUUIDPipe) payoutId: string) {
    return this.reads.payout(payoutId);
  }

  @Post('payouts')
  @RequirePermissions(Permission.PAYOUTS_PROPOSE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Prepare a payout; the amount is reserved on its statements' })
  @ApiEnvelopedResponse(PayoutDto, { status: 201 })
  async prepare(
    @CurrentPrincipal() principal: Principal,
    @Body() body: PreparePayoutDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation('payouts', principal, context, key, body);
    const { payoutId } = await this.once(m, 201, async (tx) => ({
      payoutId: await this.payouts.prepare(
        tx,
        {
          ...body,
          amountMinor: body.amountMinor === undefined ? undefined : BigInt(body.amountMinor),
          allocations: body.allocations?.map((a) => ({
            statementId: a.statementId,
            amountMinor: BigInt(a.amountMinor),
          })),
        },
        m.actor,
      ),
    }));
    return this.reads.payout(payoutId);
  }

  @Post('payouts/:payoutId/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Approve a prepared payout (not its preparer)' })
  @ApiEnvelopedResponse(PayoutDto)
  approve(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: ApprovePayoutDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/approve`, principal, context, key, body);
    return this.step(m, payoutId, (tx) => this.payouts.approve(tx, { payoutId, ...body }, m.actor));
  }

  @Post('payouts/:payoutId/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Reject a prepared payout (not its preparer)' })
  @ApiEnvelopedResponse(PayoutDto)
  reject(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: PayoutReasonDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/reject`, principal, context, key, body);
    return this.step(m, payoutId, (tx) => this.payouts.reject(tx, { payoutId, ...body }, m.actor));
  }

  @Post('payouts/:payoutId/cancel')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_PROPOSE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Cancel an unsent payout (an approved one also needs payouts.approve)' })
  @ApiEnvelopedResponse(PayoutDto)
  cancel(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: PayoutReasonDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/cancel`, principal, context, key, body);
    const approver = principal.permissions.has(Permission.PAYOUTS_APPROVE);
    return this.step(m, payoutId, (tx) =>
      this.payouts.cancel(tx, { payoutId, ...body }, m.actor, approver),
    );
  }

  @Post('payouts/:payoutId/mark-sent')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_EXECUTE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Record as sent, BEFORE making the transfer or cash handover' })
  @ApiEnvelopedResponse(PayoutDto)
  markSent(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: SendPayoutDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/mark-sent`, principal, context, key, body);
    return this.step(m, payoutId, (tx) =>
      this.payouts.markSent(tx, { payoutId, ...body }, m.actor),
    );
  }

  @Post('payouts/:payoutId/confirm')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_EXECUTE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Confirm with evidence that the money arrived (not the sender)' })
  @ApiEnvelopedResponse(PayoutDto)
  confirm(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: PayoutOutcomeDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/confirm`, principal, context, key, body);
    return this.step(m, payoutId, (tx) => this.payouts.confirm(tx, { payoutId, ...body }, m.actor));
  }

  @Post('payouts/:payoutId/report-failed')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_EXECUTE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Record with evidence that the payment failed (not the sender)' })
  @ApiEnvelopedResponse(PayoutDto)
  reportFailed(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: FailPayoutDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/report-failed`, principal, context, key, body);
    return this.step(m, payoutId, (tx) =>
      this.payouts.reportFailed(tx, { payoutId, ...body }, m.actor),
    );
  }

  @Post('payouts/:payoutId/report-unknown')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_EXECUTE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'The outcome cannot be told: the amount stays reserved' })
  @ApiEnvelopedResponse(PayoutDto)
  reportUnknown(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: PayoutStepDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/report-unknown`, principal, context, key, body);
    return this.step(m, payoutId, (tx) =>
      this.payouts.reportUnknown(tx, { payoutId, ...body }, m.actor),
    );
  }

  // ── provider payouts, reconciliation and returns (R7) ───────────────────────

  @Post('payouts/:payoutId/execute')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_EXECUTE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({
    summary: 'Send a provider payout: the worker calls the provider, never this request',
  })
  @ApiEnvelopedResponse(PayoutDto)
  execute(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: PayoutStepDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/execute`, principal, context, key, body);
    return this.step(m, payoutId, (tx) =>
      this.provider.requestExecution(tx, { payoutId, ...body }, m.actor),
    );
  }

  @Post('payouts/:payoutId/fee')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_EXECUTE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({
    summary: 'Record the confirmed fee of a succeeded payout (the platform bears it)',
  })
  @ApiEnvelopedResponse(PayoutDto)
  recordFee(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: RecordFeeDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/fee`, principal, context, key, body);
    return this.step(m, payoutId, (tx) =>
      this.payouts.recordFee(
        tx,
        {
          payoutId,
          expectedVersion: body.expectedVersion,
          feeMinor: BigInt(body.feeMinor),
          reference: body.reference,
        },
        m.actor,
      ),
    );
  }

  @Post('payouts/:payoutId/cancel-unsent')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({
    summary: 'Cancel a provider payout whose provider call was never started (another person)',
  })
  @ApiEnvelopedResponse(PayoutDto)
  cancelUnsent(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: PayoutReasonDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/cancel-unsent`, principal, context, key, body);
    return this.step(m, payoutId, (tx) =>
      this.provider.cancelUnsent(tx, { payoutId, ...body }, m.actor),
    );
  }

  @Get('payouts/:payoutId/return-evidence')
  @RequirePermissions(Permission.PAYOUTS_RECONCILE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'A 5-minute link to the return evidence file (audited)' })
  @ApiEnvelopedResponse(EvidenceLinkDto)
  returnEvidence(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.returns.evidence(payoutId, {
      userId: principal.userId,
      requestId: context.requestId,
    });
  }

  @Post('payouts/:payoutId/recheck')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_RECONCILE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Ask the worker to read the provider about this payout now' })
  @ApiEnvelopedResponse(PayoutDto)
  recheck(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/recheck`, principal, context, key, {});
    return this.step(m, payoutId, (tx) => this.reconciliation.recheck(tx, { payoutId }, m.actor));
  }

  @Post('payouts/:payoutId/not-found/propose')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_RECONCILE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({
    summary: 'Propose that the provider holds nothing for this payout (age and repeated checks)',
  })
  @ApiEnvelopedResponse(PayoutDto)
  proposeNotFound(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: NotFoundProposalDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/not-found/propose`, principal, context, key, body);
    return this.step(m, payoutId, (tx) =>
      this.reconciliation.proposeNotFound(tx, { payoutId, ...body }, m.actor),
    );
  }

  @Post('payouts/:payoutId/not-found/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_RECONCILE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Approve a "not found" proposal (not its proposer): the payout fails' })
  @ApiEnvelopedResponse(PayoutDto)
  approveNotFound(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: PayoutStepDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/not-found/approve`, principal, context, key, body);
    return this.step(m, payoutId, (tx) =>
      this.reconciliation.approveNotFound(tx, { payoutId, ...body }, m.actor),
    );
  }

  @Post('payouts/:payoutId/return/propose')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_RECONCILE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Propose that the bank returned a succeeded payout, with evidence' })
  @ApiEnvelopedResponse(PayoutDto)
  proposeReturn(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: ProposeReturnDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/return/propose`, principal, context, key, body);
    return this.step(m, payoutId, (tx) => this.returns.propose(tx, { payoutId, ...body }, m.actor));
  }

  @Post('payouts/:payoutId/return/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_RECONCILE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({
    summary:
      'Approve a return (not its proposer): reverses the payout posting, due again next statement',
  })
  @ApiEnvelopedResponse(PayoutDto)
  approveReturn(
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: PayoutStepDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`payouts/${payoutId}/return/approve`, principal, context, key, body);
    return this.step(m, payoutId, (tx) => this.returns.approve(tx, { payoutId, ...body }, m.actor));
  }

  // ── destinations ────────────────────────────────────────────────────────────

  @Get('destinations')
  @ApiOperation({ summary: 'Payout destinations (masked), newest first' })
  @ApiEnvelopedResponse(DestinationPageDto)
  listDestinations(@Query() query: DestinationsQuery) {
    return this.reads.destinations(query);
  }

  @Post('destinations')
  @RequirePermissions(Permission.PAYOUT_DESTINATIONS_MANAGE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Propose a destination; another person must verify it' })
  @ApiEnvelopedResponse(DestinationDto, { status: 201 })
  async propose(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ProposeDestinationDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation('destinations', principal, context, key, body);
    const { destinationId } = await this.once(m, 201, async (tx) => ({
      destinationId: await this.destinations.propose(tx, body, m.actor),
    }));
    return this.reads.destination(destinationId);
  }

  @Post('destinations/:destinationId/verify')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUT_DESTINATIONS_MANAGE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Verify a proposed destination (not its proposer)' })
  @ApiEnvelopedResponse(DestinationDto)
  async verify(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`destinations/${destinationId}/verify`, principal, context, key, {});
    await this.once(m, 200, async (tx) => {
      await this.destinations.verify(tx, destinationId, m.actor);
      return {};
    });
    return this.reads.destination(destinationId);
  }

  @Post('destinations/:destinationId/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUT_DESTINATIONS_MANAGE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Reject a proposed destination' })
  @ApiEnvelopedResponse(DestinationDto)
  async rejectDestination(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: CloseReasonDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`destinations/${destinationId}/reject`, principal, context, key, body);
    await this.once(m, 200, async (tx) => {
      await this.destinations.reject(tx, destinationId, body.reason, m.actor);
      return {};
    });
    return this.reads.destination(destinationId);
  }

  @Post('destinations/:destinationId/retire')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUT_DESTINATIONS_MANAGE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Retire a destination; unsent payouts to it cancel at their next step' })
  @ApiEnvelopedResponse(DestinationDto)
  async retire(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: CloseReasonDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`destinations/${destinationId}/retire`, principal, context, key, body);
    await this.once(m, 200, async (tx) => {
      await this.destinations.retire(tx, destinationId, body.reason, m.actor);
      return {};
    });
    return this.reads.destination(destinationId);
  }

  // ── collections ─────────────────────────────────────────────────────────────

  @Get('collections')
  @ApiOperation({ summary: 'Collections from merchants, newest first' })
  @ApiEnvelopedResponse(CollectionPageDto)
  listCollections(@Query() query: CollectionsQuery) {
    return this.reads.collections(query);
  }

  @Post('collections')
  @RequirePermissions(Permission.PAYOUTS_EXECUTE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Record money received from a merchant who owes' })
  @ApiEnvelopedResponse(CollectionDto, { status: 201 })
  async record(
    @CurrentPrincipal() principal: Principal,
    @Body() body: RecordCollectionDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation('collections', principal, context, key, body);
    const { collectionId } = await this.once(m, 201, async (tx) => ({
      collectionId: await this.collections.record(
        tx,
        { ...body, amountMinor: BigInt(body.amountMinor) },
        m.actor,
      ),
    }));
    return this.reads.collection(collectionId);
  }

  @Post('collections/:collectionId/confirm')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_EXECUTE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Confirm a receipt (not its recorder); posts it' })
  @ApiEnvelopedResponse(CollectionDto)
  async confirmCollection(
    @Param('collectionId', ParseUUIDPipe) collectionId: string,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`collections/${collectionId}/confirm`, principal, context, key, {});
    await this.once(m, 200, async (tx) => {
      await this.collections.confirm(tx, collectionId, m.actor);
      return {};
    });
    return this.reads.collection(collectionId);
  }

  @Post('collections/:collectionId/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_EXECUTE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Reject a recorded receipt' })
  @ApiEnvelopedResponse(CollectionDto)
  async rejectCollection(
    @Param('collectionId', ParseUUIDPipe) collectionId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: CloseReasonDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const m = this.mutation(`collections/${collectionId}/reject`, principal, context, key, body);
    await this.once(m, 200, async (tx) => {
      await this.collections.reject(tx, collectionId, body.reason, m.actor);
      return {};
    });
    return this.reads.collection(collectionId);
  }
}
