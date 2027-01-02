import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import {
  DOCUMENT_FORMATS,
  DOCUMENT_LANGUAGES,
  type DocumentFormat,
  type DocumentLanguage,
  REPORT_NAMES,
} from '../../../platform/documents/index.js';

const KINDS = ['text', 'code', 'money', 'count', 'instant', 'day'];

class ReportFactDto {
  @ApiProperty() label!: string;
  @ApiProperty() value!: string;
  @ApiProperty({ enum: KINDS }) kind!: string;
}
class ReportColumnDto {
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: KINDS, description: 'money: an exact decimal; instant: ISO, UTC' })
  kind!: string;
}
class ReportRowDto {
  @ApiProperty({ enum: ['line', 'detail', 'total'] }) role!: string;
  @ApiProperty({ type: 'array', items: { type: 'string', nullable: true } })
  cells!: (string | null)[];
}
class ReportTableDto {
  @ApiProperty({ nullable: true, type: String }) title!: string | null;
  @ApiProperty({ type: [ReportColumnDto] }) columns!: ReportColumnDto[];
  @ApiProperty({ type: [ReportRowDto] }) rows!: ReportRowDto[];
  @ApiProperty({ description: 'Said when there are no rows' }) empty!: string;
  @ApiPropertyOptional({ description: 'Only the first rows are here; a file holds them all' })
  more?: boolean;
}
class ReportContentDto {
  @ApiProperty({ enum: DOCUMENT_LANGUAGES }) language!: DocumentLanguage;
  @ApiProperty() title!: string;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ type: [ReportFactDto] }) facts!: ReportFactDto[];
  @ApiProperty({ type: [String] }) warnings!: string[];
  @ApiProperty({ type: [ReportTableDto] }) tables!: ReportTableDto[];
}
class ReportDesignDto {
  @ApiProperty({ nullable: true, type: String }) logoUrl!: string | null;
  @ApiProperty({ enum: ['START', 'CENTER', 'END'] }) logoPosition!: string;
  @ApiProperty({ nullable: true, type: String }) companyName!: string | null;
  @ApiProperty({ type: [String] }) companyLines!: string[];
  @ApiProperty({ nullable: true, type: String }) headerText!: string | null;
  @ApiProperty({ nullable: true, type: String }) footerText!: string | null;
  @ApiProperty({ example: '#D13B00' }) accentColor!: string;
  @ApiProperty({ enum: ['A4', 'LETTER'] }) paper!: string;
  @ApiProperty({ enum: ['PORTRAIT', 'LANDSCAPE'] }) orientation!: string;
  @ApiProperty({ enum: ['SMALL', 'NORMAL', 'LARGE'] }) textSize!: string;
  @ApiProperty() pageNumbers!: boolean;
  @ApiProperty({ nullable: true, type: String }) printedLine!: string | null;
  @ApiProperty({ type: [String] }) signatures!: string[];
}
export class ReportPreviewDto {
  @ApiProperty({ enum: REPORT_NAMES }) report!: string;
  @ApiProperty({ type: ReportContentDto }) content!: ReportContentDto;
  @ApiProperty({ type: ReportDesignDto }) design!: ReportDesignDto;
}

const LANGUAGE = { enum: DOCUMENT_LANGUAGES, description: 'Language of the report (default ar)' };

/** Query parameters every report document takes. */
export class ReportLanguageQuery {
  @ApiPropertyOptional(LANGUAGE)
  @IsOptional()
  @IsIn(DOCUMENT_LANGUAGES)
  language: DocumentLanguage = 'ar';
}
export class ReportFileQuery extends ReportLanguageQuery {
  @ApiProperty({ enum: DOCUMENT_FORMATS }) @IsIn(DOCUMENT_FORMATS) format!: DocumentFormat;
  @ApiPropertyOptional({ description: 'Open in the browser, to print, instead of saving' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true')
  @IsBoolean()
  inline?: boolean;
}

/** A receipt is always a PDF. */
export class ReceiptFileQuery extends ReportLanguageQuery {
  @ApiPropertyOptional({ description: 'Open in the browser, to print, instead of saving' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true')
  @IsBoolean()
  inline?: boolean;
}

export const REPORT_FILE_OK = {
  description: 'The report as an Excel, Word or PDF file',
  schema: { type: 'string', format: 'binary' },
} as const;
export const REPORT_FILE_TYPES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/pdf',
];
