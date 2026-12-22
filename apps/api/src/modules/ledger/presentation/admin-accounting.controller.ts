import { Controller, Get, Query, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsUUID, Matches } from 'class-validator';
import { Readable } from 'node:stream';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { RawResponse } from '../../../platform/http/envelope.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { AccountingReportsService } from '../application/accounting-reports.service.js';
import { listPostingRules } from '../application/posting-rules-listing.js';

class TrialBalanceQuery {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
  @ApiProperty({ example: 'YER' }) @Matches(/^[A-Z]{3}$/) currency!: string;
  @ApiProperty({ format: 'date-time' }) @IsDateString() asOf!: string;
}
class LedgerQuery {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
  @ApiProperty({ example: 'YER' }) @Matches(/^[A-Z]{3}$/) currency!: string;
  @ApiProperty({ format: 'date-time' }) @IsDateString() from!: string;
  @ApiProperty({ format: 'date-time' }) @IsDateString() to!: string;
}
class TrialBalanceAccountDto {
  @ApiProperty() code!: string;
  @ApiProperty() ownerType!: string;
  @ApiProperty({ nullable: true, type: String }) ownerId!: string | null;
  @ApiProperty() nameEn!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty({ nullable: true, type: String }) type!: string | null;
  @ApiProperty() normalSide!: string;
  @ApiProperty() debitMinor!: string;
  @ApiProperty() creditMinor!: string;
  @ApiProperty() balanceMinor!: string;
}
class TrialBalanceResponse {
  @ApiProperty() marketId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() asOf!: string;
  @ApiProperty({ type: [TrialBalanceAccountDto] }) accounts!: TrialBalanceAccountDto[];
  @ApiProperty() totalDebitMinor!: string;
  @ApiProperty() totalCreditMinor!: string;
  @ApiProperty() balanced!: boolean;
}

class RuleLineDto {
  @ApiProperty() code!: string;
  @ApiProperty({ nullable: true, type: String }) ownerId!: string | null;
  @ApiProperty({ enum: ['DEBIT', 'CREDIT'] }) side!: string;
  @ApiProperty({ description: 'Minor units, decimal string' }) amountMinor!: string;
  @ApiProperty({ description: 'Rendered with the example currency exponent' }) amount!: string;
}
class RuleExampleDto {
  @ApiProperty() name!: string;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  input!: Record<string, string>;
  @ApiProperty({ type: [RuleLineDto] }) lines!: RuleLineDto[];
}
class RuleReviewDto {
  @ApiProperty({ enum: ['DEVELOPMENT', 'ACCOUNTING_APPROVED'] }) status!: string;
  @ApiProperty({ nullable: true, type: String }) ref!: string | null;
  @ApiProperty({ nullable: true, type: String }) date!: string | null;
}
class PostingRuleDto {
  @ApiProperty() key!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ description: 'The version a first posting uses' }) current!: boolean;
  @ApiProperty() kind!: string;
  @ApiProperty() sourceType!: string;
  @ApiProperty({ type: [String] }) accounts!: string[];
  @ApiProperty({ type: RuleReviewDto }) review!: RuleReviewDto;
  @ApiProperty({ type: [RuleExampleDto] }) examples!: RuleExampleDto[];
}

@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 422)
@Controller('admin/accounting')
export class AdminAccountingController {
  constructor(
    private readonly reports: AccountingReportsService,
    private readonly audit: AuditLogService,
  ) {}

  @Get('posting-rules')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @ApiOperation({
    summary: 'Posting rules and their golden examples, as running (accounting review)',
  })
  @ApiEnvelopedResponse(PostingRuleDto, { isArray: true })
  postingRules() {
    return listPostingRules();
  }

  @Get('trial-balance')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @ApiOperation({ summary: 'Trial balance by market and currency at an inclusive UTC cutoff' })
  @ApiEnvelopedResponse(TrialBalanceResponse)
  trialBalance(@Query() q: TrialBalanceQuery) {
    return this.reports.trialBalance(q.marketId, q.currency, new Date(q.asOf));
  }

  @Get('general-ledger.csv')
  @RequirePermissions(Permission.ACCOUNTING_READ)
  @RawResponse()
  @ApiOperation({ summary: 'Audited, paged general ledger CSV export; end is exclusive' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV stream', schema: { type: 'string', format: 'binary' } })
  async exportCsv(
    @Query() q: LedgerQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (from >= to)
      throw new DomainError(
        'INVALID_INPUT',
        'ACCOUNTING_INVALID_RANGE',
        'The end must follow the start.',
      );
    await this.reports.validateMarket(q.marketId, q.currency);
    await this.audit.record({
      actorType: 'USER',
      actorId: principal.userId,
      action: 'accounting.general_ledger_exported',
      resourceType: 'ledger',
      requestId: context.requestId,
      metadata: { marketId: q.marketId, currency: q.currency, from: q.from, to: q.to },
    });
    const source = Readable.from(this.reports.generalLedgerCsv(q.marketId, q.currency, from, to));
    return new StreamableFile(source, {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="general-ledger.csv"',
    });
  }
}
