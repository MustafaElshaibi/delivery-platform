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
import { type OfficeCashActor, OfficeCashService } from '../application/office-cash.service.js';
import {
  ConfirmOfficeCashDto,
  OfficeCashEvidenceLinkDto,
  OfficeCashEvidenceQuery,
  OfficeCashMarketQuery,
  OfficeCashOverviewDto,
  OfficeCashRecordDto,
  OfficeCashRecordPageDto,
  OfficeCashRecordsQuery,
  ProposeOfficeCashDto,
  RejectOfficeCashDto,
} from './admin-office-cash.dto.js';

const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;
const HEADER = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};
const DEFAULT_PAGE = 50;

const actorOf = (principal: Principal, context: RequestContext): OfficeCashActor => ({
  userId: principal.userId,
  requestId: context.requestId ?? undefined,
});

const minor = (value: string | undefined) => (value === undefined ? undefined : BigInt(value));

/**
 * Office and courier cash (T-SETTLEMENT-008; D-173). Reads need `accounting.read`; each write
 * needs its own permission, a recent sign-in and an Idempotency-Key. The second person is checked
 * again for every record, whatever the role.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller('admin/office-cash')
@RequirePermissions(Permission.ACCOUNTING_READ)
export class AdminOfficeCashController {
  constructor(
    private readonly cash: OfficeCashService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private async once<T>(
    actor: OfficeCashActor,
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
        operation: `POST /api/v1/admin/office-cash/records${path}`,
        key,
        requestHash: hashRequest(body),
      },
      async (tx) => ({ status, body: await work(tx) }),
      // A record waits on the courier's cash and the market's office cash locks.
      { maxWait: 10_000, timeout: 60_000 },
    );
    return result.body;
  }

  @Get('overview')
  @ApiOperation({ summary: 'Balances, the company transfer limit and what waits, for one market' })
  @ApiEnvelopedResponse(OfficeCashOverviewDto)
  overview(@Query() query: OfficeCashMarketQuery) {
    return this.cash.overview(query.marketId);
  }

  @Get('records')
  @ApiOperation({ summary: 'Office cash records, newest first' })
  @ApiEnvelopedResponse(OfficeCashRecordPageDto)
  list(@Query() query: OfficeCashRecordsQuery) {
    return this.cash.list({ ...query, limit: query.limit ?? DEFAULT_PAGE });
  }

  @Get('records/:recordId')
  @ApiOperation({ summary: 'One office cash record' })
  @ApiEnvelopedResponse(OfficeCashRecordDto)
  get(@Param('recordId', ParseUUIDPipe) recordId: string) {
    return this.cash.get(recordId);
  }

  @Get('records/:recordId/evidence')
  @ApiOperation({ summary: 'A short-lived link to a record’s evidence file (audited)' })
  @ApiEnvelopedResponse(OfficeCashEvidenceLinkDto)
  evidence(
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Query() query: OfficeCashEvidenceQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.cash.evidence(recordId, query.which ?? 'PROPOSAL', actorOf(principal, context));
  }

  @Post('records')
  @RequirePermissions(Permission.OFFICE_CASH_RECORD)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({
    summary: 'Record office cash; a second person decides it. Only a bank deposit posts here',
  })
  @ApiEnvelopedResponse(OfficeCashRecordDto, { status: 201 })
  async propose(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ProposeOfficeCashDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const actor = actorOf(principal, context);
    const { id } = await this.once(actor, '', key, body, 201, async (tx) => ({
      id: await this.cash.propose(
        tx,
        { ...body, amountMinor: minor(body.amountMinor), countedMinor: minor(body.countedMinor) },
        actor,
      ),
    }));
    return this.cash.get(id);
  }

  @Post('records/:recordId/confirm')
  @HttpCode(200)
  @RequirePermissions(Permission.OFFICE_CASH_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Confirm a record (not its maker); the posting is made once' })
  @ApiEnvelopedResponse(OfficeCashRecordDto)
  async confirm(
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: ConfirmOfficeCashDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const actor = actorOf(principal, context);
    await this.once(actor, `/${recordId}/confirm`, key, body, 200, async (tx) => {
      await this.cash.confirm(
        tx,
        {
          ...body,
          id: recordId,
          bankReceivedMinor: minor(body.bankReceivedMinor),
          returnedMinor: minor(body.returnedMinor),
        },
        actor,
      );
      return {};
    });
    return this.cash.get(recordId);
  }

  @Post('records/:recordId/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.OFFICE_CASH_APPROVE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Reject a record (not its maker); a bank deposit cannot be rejected' })
  @ApiEnvelopedResponse(OfficeCashRecordDto)
  async reject(
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: RejectOfficeCashDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    const actor = actorOf(principal, context);
    await this.once(actor, `/${recordId}/reject`, key, body, 200, async (tx) => {
      await this.cash.reject(tx, { ...body, id: recordId }, actor);
      return {};
    });
    return this.cash.get(recordId);
  }
}
