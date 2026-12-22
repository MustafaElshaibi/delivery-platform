import { Body, Controller, Get, Headers, HttpCode, Post } from '@nestjs/common';
import {
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, IsUUID, Length } from 'class-validator';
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
import { type OutgoingActor, OutgoingMoneyService } from '../application/outgoing-money.service.js';
import { HOLD_CAUSES } from '../domain/gate.js';

const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;
const HEADER = {
  name: 'Idempotency-Key',
  required: true,
  description: '8–128 chars; a retry replays the first result',
};
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

class PlaceOutgoingHoldDto {
  @ApiProperty({ description: '3–500 characters' })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason!: string;
}

class ProposeOutgoingReleaseDto {
  @ApiProperty({ description: '20–2000 characters: what was compared, the range and the result' })
  @Transform(trim)
  @IsString()
  @Length(20, 2000)
  evidence!: string;
}

class ApproveOutgoingReleaseDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() proposalId!: string;
}

class RejectOutgoingReleaseDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() proposalId!: string;
  @ApiProperty({ description: '3–500 characters' })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  note!: string;
}

export class OutgoingHoldDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['MANUAL', 'DATABASE_IDENTITY'] }) kind!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'uuid' }) placedBy!: string;
  @ApiProperty() placedAt!: Date;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) releasedBy!: string | null;
  @ApiPropertyOptional({ type: Date, nullable: true }) releasedAt!: Date | null;
}

export class OutgoingReleaseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() evidence!: string;
  @ApiProperty() identityFingerprint!: string;
  @ApiProperty({ format: 'uuid' }) proposedBy!: string;
  @ApiProperty() proposedAt!: Date;
  @ApiProperty({ type: String, nullable: true, enum: ['APPROVED', 'REJECTED', 'SUPERSEDED'] })
  decision!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) decidedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) decidedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote!: string | null;
}

export class OutgoingMoneyStateDto {
  @ApiProperty() held!: boolean;
  @ApiProperty({ enum: HOLD_CAUSES, isArray: true }) causes!: string[];
  @ApiProperty({ type: String, nullable: true }) currentFingerprint!: string | null;
  @ApiProperty({ type: String, nullable: true }) confirmedFingerprint!: string | null;
  @ApiProperty({ type: Date, nullable: true }) confirmedAt!: Date | null;
  @ApiProperty() refundsWaiting!: number;
  @ApiProperty() payoutsWaiting!: number;
  @ApiProperty({ type: OutgoingHoldDto, isArray: true }) activeHolds!: OutgoingHoldDto[];
  @ApiProperty({ type: OutgoingReleaseDto, nullable: true })
  pendingProposal!: OutgoingReleaseDto | null;
  @ApiProperty({ type: OutgoingHoldDto, isArray: true }) holds!: OutgoingHoldDto[];
  @ApiProperty({ type: OutgoingReleaseDto, isArray: true }) proposals!: OutgoingReleaseDto[];
}

/**
 * The hold on outgoing provider money (ADR-0043). One person stops; a second person opens. Nothing
 * else opens it: no setting, no timeout.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 409)
@Controller('admin/outgoing-money')
export class AdminOutgoingMoneyController {
  constructor(
    private readonly outgoing: OutgoingMoneyService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @RequirePermissions(Permission.PAYMENTS_OUTGOING_HOLD)
  @ApiOperation({ summary: 'Whether outgoing provider money is held, why, and what waits' })
  @ApiEnvelopedResponse(OutgoingMoneyStateDto)
  view() {
    return this.outgoing.view();
  }

  @Post('holds')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYMENTS_OUTGOING_HOLD)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Stop new refund and payout calls (cancels a pending release)' })
  @ApiEnvelopedResponse(OutgoingMoneyStateDto)
  place(
    @CurrentPrincipal() principal: Principal,
    @Body() body: PlaceOutgoingHoldDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.once('holds', principal, context, key, body, (tx, actor) =>
      this.outgoing.place(tx, body.reason, actor),
    );
  }

  @Post('release-proposals')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYMENTS_OUTGOING_RELEASE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Propose a release, saying what was compared with the providers' })
  @ApiEnvelopedResponse(OutgoingMoneyStateDto)
  propose(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ProposeOutgoingReleaseDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.once('release-proposals', principal, context, key, body, (tx, actor) =>
      this.outgoing.proposeRelease(tx, body.evidence, actor),
    );
  }

  @Post('release-proposals/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYMENTS_OUTGOING_RELEASE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({
    summary:
      'Release (never the proposer): confirms this database. 409 OUTGOING_IDENTITY_CHANGED, OUTGOING_NO_PENDING_RELEASE',
  })
  @ApiEnvelopedResponse(OutgoingMoneyStateDto)
  approve(
    @CurrentPrincipal() principal: Principal,
    @Body() body: ApproveOutgoingReleaseDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.once('release-proposals/approve', principal, context, key, body, (tx, actor) =>
      this.outgoing.approve(tx, body.proposalId, actor),
    );
  }

  @Post('release-proposals/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYMENTS_OUTGOING_RELEASE)
  @RequireRecentAuth()
  @ApiHeader(HEADER)
  @ApiOperation({ summary: 'Reject a pending release (never the proposer)' })
  @ApiEnvelopedResponse(OutgoingMoneyStateDto)
  reject(
    @CurrentPrincipal() principal: Principal,
    @Body() body: RejectOutgoingReleaseDto,
    @ReqContext() context: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.once('release-proposals/reject', principal, context, key, body, (tx, actor) =>
      this.outgoing.reject(tx, body, actor),
    );
  }

  /** Runs the change once per key and answers with the state afterwards. */
  private async once(
    path: string,
    principal: Principal,
    context: RequestContext,
    key: string | undefined,
    body: unknown,
    work: (tx: TransactionClient, actor: OutgoingActor) => Promise<void>,
  ) {
    if (!key || !KEY_PATTERN.test(key)) {
      throw new ApiError(400, ErrorCode.VALIDATION_FAILED, 'Invalid Idempotency-Key header.', [
        { field: 'Idempotency-Key', issue: 'must be 8-128 characters of [A-Za-z0-9_-:.]' },
      ]);
    }
    const actor = { userId: principal.userId, requestId: context.requestId ?? undefined };
    await this.idempotency.execute(
      {
        scope: `user:${actor.userId}`,
        operation: `POST /api/v1/admin/outgoing-money/${path}`,
        key,
        requestHash: hashRequest(body),
      },
      async (tx) => {
        await work(tx, actor);
        return { status: 200, body: {} };
      },
      // Placing a hold waits for the calls being prepared.
      { maxWait: 10_000, timeout: 60_000 },
    );
    return this.outgoing.view();
  }
}
