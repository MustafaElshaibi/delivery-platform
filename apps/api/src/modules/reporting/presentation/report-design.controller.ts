import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { REPORT_NAMES } from '../../../platform/documents/index.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Permission, RequirePermissions } from '../../identity/identity.public.js';
import { REPORT_CATALOGUE } from '../domain/report-catalogue.js';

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

/** What can be designed (T-FIN-020). The design itself is the policy `platform.report_design`. */
@ApiTags('admin')
@ApiErrorResponses(401, 403)
@Controller('admin/report-design')
export class ReportDesignController {
  @Get('reports')
  @RequirePermissions(Permission.BRANDING_MANAGE)
  @ApiOperation({ summary: 'The reports a design covers, and what each can leave out' })
  @ApiEnvelopedResponse(ReportOptionsDto, { isArray: true })
  reports() {
    return REPORT_NAMES.map((report) => ({ report, ...REPORT_CATALOGUE[report] }));
  }
}
