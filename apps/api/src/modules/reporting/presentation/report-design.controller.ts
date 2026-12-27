import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiTags,
  IntersectionType,
} from '@nestjs/swagger';
import { IsIn, IsObject } from 'class-validator';
import { REPORT_NAMES, type ReportName } from '../../../platform/documents/index.js';
import { RawResponse } from '../../../platform/http/envelope.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { checkedValue, POLICIES } from '../../configuration/configuration.public.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { ReportDocuments } from '../application/report-documents.service.js';
import { REPORT_CATALOGUE } from '../domain/report-catalogue.js';
import { sampleContent } from '../domain/report-sample.js';
import {
  REPORT_FILE_OK,
  REPORT_FILE_TYPES,
  ReportFileQuery,
  ReportLanguageQuery,
  ReportPreviewDto,
} from './report-document.dto.js';

class WordsDto {
  @ApiProperty() ar!: string;
  @ApiProperty() en!: string;
}
class OptionalColumnDto {
  @ApiProperty() key!: string;
  @ApiProperty({ type: WordsDto }) label!: WordsDto;
  @ApiProperty({ description: 'Shown unless the design leaves it out' }) shown!: boolean;
}
class ReportOptionsDto {
  @ApiProperty({ enum: REPORT_NAMES }) report!: string;
  @ApiProperty({ type: WordsDto }) title!: WordsDto;
  @ApiProperty({ type: [OptionalColumnDto] }) optional!: OptionalColumnDto[];
  @ApiProperty({ description: 'Has lines that explain the line above them' }) details!: boolean;
  @ApiProperty({ description: 'Printed on its side unless the design says otherwise' })
  wide!: boolean;
}

class ReportSampleDto extends ReportLanguageQuery {
  @ApiProperty({ enum: REPORT_NAMES }) @IsIn(REPORT_NAMES) report!: ReportName;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'The value of the policy `platform.report_design`, saved or not',
  })
  @IsObject()
  design!: Record<string, unknown>;
}
class ReportSampleFileDto extends IntersectionType(ReportSampleDto, ReportFileQuery) {}

/** What can be designed (T-SETTLEMENT-010). The design itself is the policy `platform.report_design`. */
@ApiTags('admin')
@ApiErrorResponses(400, 401, 403)
@Controller('admin/report-design')
@RequirePermissions(Permission.BRANDING_MANAGE)
export class ReportDesignController {
  constructor(private readonly documents: ReportDocuments) {}

  @Get('reports')
  @ApiOperation({ summary: 'The reports a design covers, and what each can leave out' })
  @ApiEnvelopedResponse(ReportOptionsDto, { isArray: true })
  reports() {
    return REPORT_NAMES.map((report) => ({ report, ...REPORT_CATALOGUE[report] }));
  }

  @Post('sample')
  @HttpCode(200)
  @ApiOperation({ summary: 'A report with made-up figures in a design that need not be saved' })
  @ApiEnvelopedResponse(ReportPreviewDto)
  sample(@Body() body: ReportSampleDto, @CurrentPrincipal() principal: Principal) {
    return this.documents.preview(this.request(body, principal));
  }

  @Post('sample/file')
  @HttpCode(200)
  @RawResponse()
  @ApiOperation({ summary: 'The same as an Excel, Word or PDF file' })
  @ApiProduces(...REPORT_FILE_TYPES)
  @ApiOkResponse(REPORT_FILE_OK)
  sampleFile(
    @Body() body: ReportSampleFileDto,
    @CurrentPrincipal() principal: Principal,
    @ReqContext() context: RequestContext,
  ) {
    return this.documents.file({
      ...this.request(body, principal),
      format: body.format,
      inline: body.inline ?? false,
      context,
      audit: null,
    });
  }

  private request({ report, language, design }: ReportSampleDto, principal: Principal) {
    return {
      report,
      language,
      principal,
      draft: checkedValue(POLICIES['platform.report_design'], design),
      build: () => Promise.resolve(sampleContent(report, language)),
    };
  }
}
