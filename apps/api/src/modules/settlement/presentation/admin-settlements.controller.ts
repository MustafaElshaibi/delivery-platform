import { Controller, Get, Param, ParseUUIDPipe, Query, StreamableFile } from '@nestjs/common';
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
} from '../../identity/identity.public.js';
import { SettlementReadService } from '../application/settlement-read.service.js';
import {
  LinesQuery,
  RunsQuery,
  SettlementRunPageDto,
  StatementDto,
  StatementLinePageDto,
  StatementPageDto,
  StatementsQuery,
} from './settlement.dto.js';

/** Finance's read views of settlement runs and statements. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403, 404)
@Controller('admin/settlements')
@RequirePermissions(Permission.SETTLEMENTS_READ)
export class AdminSettlementsController {
  constructor(
    private readonly reads: SettlementReadService,
    private readonly audit: AuditLogService,
  ) {}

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
      requestId: context.requestId,
    });
    return new StreamableFile(Readable.from(rows), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="statement-lines.csv"',
    });
  }
}
