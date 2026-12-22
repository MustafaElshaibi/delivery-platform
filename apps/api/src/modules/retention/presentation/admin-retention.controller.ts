import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  RETENTION_CATEGORIES,
  type RetentionCategory,
} from '../../../platform/retention/retention-targets.js';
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
  HOLD_SCOPES,
  type HoldScope,
  RetentionHoldService,
} from '../application/retention-hold.service.js';
import { RetentionService } from '../application/retention.service.js';

export class RetentionPeriodDto {
  @ApiProperty({ enum: RETENTION_CATEGORIES }) category!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'null: platform' })
  marketId!: string | null;
  @ApiProperty({ type: String, nullable: true }) marketCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) countryCode!: string | null;
  @ApiProperty() days!: number;
  @ApiProperty({ type: String, nullable: true, description: 'Policy scope; null: default' })
  source!: string | null;
}

export class RetentionOverviewDto {
  @ApiProperty({
    description: 'false: this deployment only counts (production before legal review)',
  })
  purgeAllowed!: boolean;
  @ApiProperty({ type: RetentionPeriodDto, isArray: true }) periods!: RetentionPeriodDto[];
}

export class RetentionRunDetailDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) marketId!: string | null;
  @ApiProperty() days!: number;
  @ApiProperty({ format: 'date-time' }) cutoff!: string;
  @ApiProperty() eligible!: number;
  @ApiProperty() held!: number;
  @ApiProperty() deleted!: number;
}

export class RetentionRunDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: RETENTION_CATEGORIES }) category!: string;
  @ApiProperty({ enum: ['DRY_RUN', 'PURGE'] }) mode!: string;
  @ApiProperty({ enum: ['SCHEDULED', 'MANUAL'] }) trigger!: string;
  @ApiProperty({ enum: ['RUNNING', 'COMPLETED', 'BLOCKED', 'FAILED'] }) status!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) requestedBy!: string | null;
  @ApiProperty() startedAt!: Date;
  @ApiProperty({ type: Date, nullable: true }) finishedAt!: Date | null;
  @ApiProperty() eligibleCount!: number;
  @ApiProperty() heldCount!: number;
  @ApiProperty() deletedCount!: number;
  @ApiProperty({ type: RetentionRunDetailDto, isArray: true }) details!: unknown;
  @ApiProperty({ type: String, nullable: true }) error!: string | null;
}

export class RetentionHoldDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, nullable: true, description: 'null: every category' })
  category!: string | null;
  @ApiProperty({ enum: HOLD_SCOPES }) scope!: string;
  @ApiProperty({ type: String, nullable: true }) countryCode!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) marketId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) userId!: string | null;
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'uuid' }) createdBy!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) releasedBy!: string | null;
  @ApiProperty({ type: Date, nullable: true }) releasedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) releaseReason!: string | null;
}

export class DryRunDto {
  @ApiProperty({ required: false, enum: RETENTION_CATEGORIES, description: 'Default: all' })
  @IsOptional()
  @IsIn(RETENTION_CATEGORIES)
  category?: RetentionCategory;
}

class RetentionRunsQuery {
  @IsOptional() @IsIn(RETENTION_CATEGORIES) category?: RetentionCategory;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class PlaceHoldDto {
  @ApiProperty({ required: false, enum: RETENTION_CATEGORIES, description: 'Default: all' })
  @IsOptional()
  @IsIn(RETENTION_CATEGORIES)
  category?: RetentionCategory;
  @ApiProperty({ enum: HOLD_SCOPES }) @IsIn(HOLD_SCOPES) scope!: HoldScope;
  @ApiProperty({ required: false, example: 'YE' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  countryCode?: string;
  @ApiProperty({ required: false, format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;
  @ApiProperty({ required: false, format: 'uuid' }) @IsOptional() @IsUUID() userId?: string;
  @ApiProperty({ description: 'Why the data must be kept; recorded and audited' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class ReleaseHoldDto {
  @ApiProperty() @IsString() @Length(3, 500) reason!: string;
}

/**
 * Data Retention (T-OPS-006, D-023). Periods are policies (`retention.*`, edited and versioned
 * through the policies API); here: what applies, dry runs, past runs and legal holds. There is no
 * manual purge: deleting happens only in the scheduled worker run.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/retention')
@RequirePermissions(Permission.RETENTION_READ)
export class AdminRetentionController {
  constructor(
    private readonly retention: RetentionService,
    private readonly holds: RetentionHoldService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Effective retention periods and whether purging is enabled' })
  @ApiEnvelopedResponse(RetentionOverviewDto)
  async overview() {
    return { purgeAllowed: this.retention.purgeAllowed, periods: await this.retention.effective() };
  }

  @Post('dry-runs')
  @ApiOperation({ summary: 'Count what a purge would delete and what holds keep; deletes nothing' })
  @ApiEnvelopedResponse(RetentionRunDto, { status: 201, isArray: true })
  async dryRun(@CurrentPrincipal() principal: Principal, @Body() body: DryRunDto) {
    const request = { mode: 'DRY_RUN', trigger: 'MANUAL', requestedBy: principal.userId } as const;
    return body.category
      ? [await this.retention.run({ ...request, category: body.category })]
      : this.retention.runAll(request);
  }

  @Get('runs')
  @ApiOperation({ summary: 'Recent runs, newest first' })
  @ApiQuery({ name: 'category', required: false, enum: RETENTION_CATEGORIES })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiEnvelopedResponse(RetentionRunDto, { isArray: true })
  runs(@Query() query: RetentionRunsQuery) {
    return this.retention.runs(query.limit ?? 20, query.category);
  }

  @Get('holds')
  @ApiOperation({ summary: 'Legal holds, active first' })
  @ApiEnvelopedResponse(RetentionHoldDto, { isArray: true })
  listHolds() {
    return this.holds.list();
  }

  @Post('holds')
  @RequirePermissions(Permission.RETENTION_MANAGE)
  @ApiOperation({ summary: 'Place a legal hold: nothing it covers is purged' })
  @ApiEnvelopedResponse(RetentionHoldDto, { status: 201 })
  place(
    @CurrentPrincipal() principal: Principal,
    @Body() body: PlaceHoldDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.holds.place({ userId: principal.userId, requestId: ctx.requestId }, body);
  }

  @RequireRecentAuth()
  @Post('holds/:holdId/release')
  @RequirePermissions(Permission.RETENTION_MANAGE)
  @ApiOperation({ summary: 'Release a legal hold (recent authentication required)' })
  @ApiEnvelopedResponse(RetentionHoldDto, { status: 201 })
  release(
    @CurrentPrincipal() principal: Principal,
    @Param('holdId', ParseUUIDPipe) holdId: string,
    @Body() body: ReleaseHoldDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.holds.release(
      { userId: principal.userId, requestId: ctx.requestId },
      holdId,
      body.reason,
    );
  }
}
