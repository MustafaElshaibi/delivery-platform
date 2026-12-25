import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBase64, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CatalogImportPreviewDto {
  @ApiProperty({
    description: 'The CSV file, base64. At most 512 KB and 2000 rows; UTF-8, with or without a BOM',
  })
  @IsString()
  @IsBase64()
  @MaxLength(1_000_000)
  fileBase64!: string;
}

export class CatalogImportDto extends CatalogImportPreviewDto {
  @ApiProperty({ description: 'The `fingerprint` of the preview being confirmed' })
  @Matches(/^[0-9a-f]{64}$/)
  fingerprint!: string;
}

export class CatalogImportFileQueryDto {
  @ApiPropertyOptional({ enum: ['en', 'ar'], description: 'Language of the column titles' })
  @IsOptional()
  @IsIn(['en', 'ar'])
  language?: 'en' | 'ar';
}

export class CatalogImportFileDto {
  @ApiProperty({ example: 'catalog.csv' }) fileName!: string;
  @ApiProperty({ description: 'UTF-8 CSV text starting with a byte-order mark' }) content!: string;
  @ApiProperty({ description: 'Rows under the titles; 0 for an empty catalogue' }) rows!: number;
}

export class ImportNewCategoryDto {
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
}

export class ImportNewSizeDto {
  @ApiProperty() row!: number;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ description: 'Minor units' }) priceMinor!: string;
}

export class ImportNewProductDto {
  @ApiProperty() row!: number;
  @ApiProperty() category!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ description: 'Minor units; with sizes, the lowest of their prices' })
  priceMinor!: string;
  @ApiProperty() requiresPrescription!: boolean;
  @ApiProperty({ type: [ImportNewSizeDto] }) sizes!: ImportNewSizeDto[];
}

export class ImportChangeDto {
  @ApiProperty() row!: number;
  @ApiProperty({
    enum: [
      'category',
      'name',
      'nameAr',
      'description',
      'price',
      'requiresPrescription',
      'variant',
      'variantAr',
      'variantPrice',
    ],
  })
  field!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Old value; amounts in minor units' })
  from!: string | null;
  @ApiProperty() to!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Current name of the size changed' })
  size!: string | null;
}

export class ImportUpdateDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: [ImportChangeDto] }) changes!: ImportChangeDto[];
}

export class ImportRowErrorDto {
  @ApiProperty({ description: 'As a spreadsheet numbers it; the titles are row 1' }) row!: number;
  @ApiProperty() column!: string;
  @ApiProperty() code!: string;
  @ApiProperty() message!: string;
}

export class ImportCurrencyDto {
  @ApiProperty({ example: 'YER' }) code!: string;
  @ApiProperty({ example: 2, description: 'Decimals of the currency' }) exponent!: number;
}

export class CatalogImportPlanDto {
  @ApiProperty({ description: 'Send it back with the same file to confirm' }) fingerprint!: string;
  @ApiProperty({ type: ImportCurrencyDto }) currency!: ImportCurrencyDto;
  @ApiProperty() rowCount!: number;
  @ApiProperty({ description: 'Existing products in the file that stay as they are' })
  unchanged!: number;
  @ApiProperty({ type: [ImportNewCategoryDto] }) newCategories!: ImportNewCategoryDto[];
  @ApiProperty({ type: [ImportNewProductDto] }) creates!: ImportNewProductDto[];
  @ApiProperty({ type: [ImportUpdateDto] }) updates!: ImportUpdateDto[];
  @ApiProperty({ type: [ImportRowErrorDto], description: 'The first 500' })
  errors!: ImportRowErrorDto[];
  @ApiProperty() errorCount!: number;
  @ApiProperty({ description: 'No errors and at least one change' }) canImport!: boolean;
}

export class CatalogImportResultDto {
  @ApiProperty() createdProducts!: number;
  @ApiProperty() updatedProducts!: number;
  @ApiProperty() createdCategories!: number;
}
