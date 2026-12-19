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
import { type AdjustmentActor, AdjustmentService } from '../application/adjustment.service.js';
import { type AdjustmentStatus } from '../domain/adjustment.js';
import {
  AdjustmentDto,
  AdjustmentPageDto,
  AdjustmentsQuery,
  ApproveAdjustmentDto,
  ProposeAdjustmentDto,
  RejectAdjustmentDto,
} from './admin-adjustments.dto.js';

const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;
const HEADER = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};
const DEFAULT_PAGE = 50;

const actorOf = (principal: Principal, context: RequestContext): AdjustmentActor => ({
  userId: principal.userId,
  requestId: context.requestId ?? undefined,
});

/**
 * Authorised ledger adjustments (settlement-lifecycle §3.1 templates, R8). Reads need
 * `accounting.read`; each write needs its own permission, a recent sign-in and an Idempotency-Key.
 * The person is checked again for every four-eyes step, whatever the role.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin/ledger/adjustments')
@RequirePermissions(Permission.ACCOUNTING_READ)
export class AdminAdjustmentsController {
  constructor(
    private readonly adjustments: AdjustmentService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private async once<T>(
    actor: AdjustmentActor,
    path: string,
    key: string | undefined,
    body: unknown,
    status: number,
    work: (tx: TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!key || !KEY_PATTERN.test(key)) {
      throw new ApiError(400, ErrorCode.VALIDATION_FAILED, 'Invalid Idempotency-Key header.', [
        { field: 'Idempotency-Key', issue: 'must be 8-128 characters of [A-Za-z0-9_-:.]' },
      ]);
    }
    const result = await this.idempotency.execute<T>(
      {
        scope: `user:${actor.userId}`,
        operation: `POST /api/v1/admin/ledger/adjustments${path}`,
        key,
        requestHash: hashRequest(body),
      },
      async (tx) => ({ status, body: await work(tx) }),
      // A transition waits on the party lock.
      { maxWait: 10_000, timeout: 60_000 },
    );
    return result.body;
  }

  @Get()
  @ApiOperation({ summary: 'Adjustments, newest first' })
  @ApiEnvelopedResponse(AdjustmentPageDto)
  list(@Query() query: AdjustmentsQuery) {
    return this.adjustments.list({
      status: query.status as AdjustmentStatus | undefined,
      marketId: query.marketId,
      partyId: query.partyId,
      cursor: query.cursor,
      limit: query.limit ?? DEFAULT_PAGE,
    });
  }

  @Get(':adjustmentId')
  @ApiOperation({ summary: 'One adjustment with its hash and version' })
  @ApiEnvelopedResponse(AdjustmentDto)
  get(@Param('adjustmentId', ParseUUIDPipe) adjustmentId: string) {
    return this.adjustments.get(adjustmentId);
  }

  @Post()
  @RequirePermissions(Permission.LEDGER_ADJUSTMENTS_PROPOSE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Propose a template adjustment or a reversal; nothing is posted yet' })
  @ApiEnvelopedResponse(AdjustmentDto, { status: 201 })
  async propose(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ProposeAdjustmentDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const actor = actorOf(principal, context);
    const { id } = await this.once(actor, '', key, body, 201, async (tx) => ({
      id: await this.adjustments.propose(
        tx,
        {
          ...body,
          amountMinor: body.amountMinor === undefined ? undefined : BigInt(body.amountMinor),
        },
        actor,
      ),
    }));
    return this.adjustments.get(id);
  }

  @Post(':adjustmentId/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.LEDGER_ADJUSTMENTS_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Approve a proposal (not its proposer); the posting is made once' })
  @ApiEnvelopedResponse(AdjustmentDto)
  async approve(
    @Param('adjustmentId', ParseUUIDPipe) adjustmentId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: ApproveAdjustmentDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const actor = actorOf(principal, context);
    await this.once(actor, `/${adjustmentId}/approve`, key, body, 200, async (tx) => {
      await this.adjustments.approve(tx, { adjustmentId, ...body }, actor);
      return {};
    });
    return this.adjustments.get(adjustmentId);
  }

  @Post(':adjustmentId/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.LEDGER_ADJUSTMENTS_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Reject a proposal (not its proposer)' })
  @ApiEnvelopedResponse(AdjustmentDto)
  async reject(
    @Param('adjustmentId', ParseUUIDPipe) adjustmentId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: RejectAdjustmentDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const actor = actorOf(principal, context);
    await this.once(actor, `/${adjustmentId}/reject`, key, body, 200, async (tx) => {
      await this.adjustments.reject(tx, { adjustmentId, ...body }, actor);
      return {};
    });
    return this.adjustments.get(adjustmentId);
  }
}
