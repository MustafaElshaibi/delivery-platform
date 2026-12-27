import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Readable } from 'node:stream';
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
  RequireRecentAuth,
} from '../../identity/identity.public.js';
import {
  REPORT_FILE_OK,
  REPORT_FILE_TYPES,
  ReportDocuments,
  ReportFileQuery,
  ReportLanguageQuery,
  ReportPreviewDto,
} from '../../reporting/reporting.public.js';
import { SettlementDocuments } from '../application/settlement-documents.service.js';
import { SettlementReadService } from '../application/settlement-read.service.js';
import { StatementApprovalService } from '../application/statement-approval.service.js';
import { StatementBuilderService } from '../application/statement-builder.service.js';
import {
  CreateRunDto,
  LinesQuery,
  RunsQuery,
  SettlementRunDto,
  SettlementRunPageDto,
  StatementActionDto,
  StatementDto,
  StatementLinePageDto,
  StatementPageDto,
  StatementReasonDto,
  StatementsQuery,
} from './settlement.dto.js';

const action = (
  statementId: string,
  principal: Principal,
  body: StatementActionDto,
  context: RequestContext,
) => ({
  statementId,
  actorId: principal.userId,
  expectedVersion: body.expectedVersion,
  expectedHash: body.expectedHash,
  requestId: context.requestId ?? undefined,
});

/**
 * Finance's settlement runs and statements. Reads need `settlements.read`; every write needs a
 * recent sign-in, and approval decisions are a different permission from preparation.
 */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404, 409)
@Controller('admin/settlements')
@RequirePermissions(Permission.SETTLEMENTS_READ)
export class AdminSettlementsController {
  constructor(
    private readonly reads: SettlementReadService,
    private readonly audit: AuditLogService,
    private readonly builder: StatementBuilderService,
    private readonly approvals: StatementApprovalService,
    private readonly content: SettlementDocuments,
    private readonly documents: ReportDocuments,
  ) {}

  @Post('runs')
  @RequirePermissions(Permission.SETTLEMENTS_PREPARE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Request a manual run; the worker builds it' })
  @ApiEnvelopedResponse(SettlementRunDto, { status: 201 })
  async createRun(
    @CurrentPrincipal() principal: Principal,
    @Body() body: CreateRunDto,
    @ReqContext() context: RequestContext,
  ) {
    const runId = await this.builder.createRun({
      marketId: body.marketId,
      stream: body.stream,
      cutoffAt: new Date(body.cutoffAt),
      actorId: principal.userId,
      requestId: context.requestId ?? undefined,
    });
    return this.reads.run(runId);
  }

  @Post('statements/:statementId/submit')
  @HttpCode(200)
  @RequirePermissions(Permission.SETTLEMENTS_PREPARE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Send a draft statement for approval' })
  @ApiEnvelopedResponse(StatementDto)
  async submit(
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: StatementActionDto,
    @ReqContext() context: RequestContext,
  ) {
    await this.approvals.submit(action(statementId, principal, body, context));
    return this.reads.statement(statementId);
  }

  @Post('statements/:statementId/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.SETTLEMENTS_APPROVE)
  @RequireRecentAuth()
  @ApiOperation({
    summary: 'Approve a submitted statement (not its submitter); posts the merchant offset',
  })
  @ApiEnvelopedResponse(StatementDto)
  async approve(
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: StatementActionDto,
    @ReqContext() context: RequestContext,
  ) {
    await this.approvals.approve(action(statementId, principal, body, context));
    return this.reads.statement(statementId);
  }

  @Post('statements/:statementId/return')
  @HttpCode(200)
  @RequirePermissions(Permission.SETTLEMENTS_APPROVE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Return a submitted statement to draft (not its submitter)' })
  @ApiEnvelopedResponse(StatementDto)
  async returnToDraft(
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: StatementReasonDto,
    @ReqContext() context: RequestContext,
  ) {
    await this.approvals.returnToDraft({
      ...action(statementId, principal, body, context),
      reason: body.reason,
    });
    return this.reads.statement(statementId);
  }

  @Post('statements/:statementId/void')
  @HttpCode(200)
  @RequirePermissions(Permission.SETTLEMENTS_PREPARE)
  @RequireRecentAuth()
  @ApiOperation({ summary: 'Void a draft; its entries and carried remainders are released' })
  @ApiEnvelopedResponse(StatementDto)
  async voidStatement(
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() body: StatementReasonDto,
    @ReqContext() context: RequestContext,
  ) {
    await this.builder.voidStatement({
      ...action(statementId, principal, body, context),
      reason: body.reason,
    });
    return this.reads.statement(statementId);
  }

  @Get('runs')
  @ApiOperation({ summary: 'Settlement runs, newest first' })
  @ApiEnvelopedResponse(SettlementRunPageDto)
  runs(@Query() query: RunsQuery) {
    return this.reads.runs(query);
  }

  @Get('statements')
  @ApiOperation({ summary: 'Settlement statements, newest first' })
  @ApiEnvelopedResponse(StatementPageDto)
  statements(@Query() query: StatementsQuery) {
    return this.reads.statements(query);
  }

  @Get('statements/:statementId')
  @ApiOperation({ summary: 'One statement with its totals, hash and version' })
  @ApiEnvelopedResponse(StatementDto)
  statement(@Param('statementId', ParseUUIDPipe) statementId: string) {
    return this.reads.statement(statementId);
  }

  @Get('statements/:statementId/lines')
  @ApiOperation({ summary: 'The immutable lines of a statement, in line order' })
  @ApiEnvelopedResponse(StatementLinePageDto)
  lines(@Param('statementId', ParseUUIDPipe) statementId: string, @Query() query: LinesQuery) {
    return this.reads.lines(statementId, query);
  }

  @Get('statements/:statementId/document')
  @ApiOperation({ summary: 'A statement with its lines as it will be printed, in its design' })
  @ApiEnvelopedResponse(ReportPreviewDto)
  statementPreview(
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @Query() { language }: ReportLanguageQuery,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.documents.preview({
      report: 'settlement-statement',
      language,
      principal,
      build: (lines) => this.content.statement(statementId, language, lines),
    });
  }

  @Get('statements/:statementId/document/file')
  @RawResponse()
  @ApiOperation({ summary: 'Audited: a statement with its lines as an Excel, Word or PDF file' })
  @ApiProduces(...REPORT_FILE_TYPES)
  @ApiOkResponse(REPORT_FILE_OK)
  statementFile(
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @Query() { language, format, inline }: ReportFileQuery,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.documents.file({
      report: 'settlement-statement',
      language,
      format,
      inline: inline ?? false,
      principal,
      context,
      build: (lines) => this.content.statement(statementId, language, lines),
      audit: {
        action: 'settlement.statement_exported',
        resourceType: 'settlement_statement',
        resourceId: statementId,
        metadata: {},
      },
    });
  }

  @Get('statements/:statementId/lines.csv')
  @RawResponse()
  @ApiOperation({ summary: 'Audited CSV of the lines of a statement' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV stream', schema: { type: 'string', format: 'binary' } })
  async linesCsv(
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    const rows = await this.reads.linesCsv(statementId);
    await this.audit.record({
      actorType: 'USER',
      actorId: principal.userId,
      action: 'settlement.statement_exported',
      resourceType: 'settlement_statement',
      resourceId: statementId,
      requestId: context.requestId ?? undefined,
    });
    return new StreamableFile(Readable.from(rows), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="statement-lines.csv"',
    });
  }
}
