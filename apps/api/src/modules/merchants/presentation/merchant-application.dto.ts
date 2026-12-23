import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsNotEmptyObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { APPLICATION_STATES, type ApplicationState } from '../domain/merchant-application.js';
import { MERCHANT_DOCUMENT_TYPES, STORE_TYPE_CODE } from '../domain/store-types.js';
import { StoreLocationDto } from './merchant.dto.js';
import { StoreTypeSummaryDto } from './store-type.dto.js';

const DOCUMENT_STATES = ['MISSING', 'SUBMITTED', 'ACCEPTED', 'REJECTED'];

export class MerchantApplicationRequestDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() cityId!: string;
  @ApiProperty({
    example: 'RESTAURANT',
    description: 'A kind from GET /me/merchant-application/options for that market',
  })
  @IsString()
  @Matches(STORE_TYPE_CODE)
  storeType!: string;
  @ApiProperty({ description: 'The store name' }) @IsString() @Length(1, 150) name!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  nameAr?: string | null;
  @ApiProperty() @IsString() @Length(5, 500) addressText!: string;
  @ApiProperty({ type: StoreLocationDto })
  @IsNotEmptyObject()
  @ValidateNested()
  @Type(() => StoreLocationDto)
  location!: StoreLocationDto;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'The store’s own number' })
  @IsOptional()
  @IsString()
  @Length(5, 32)
  phone?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'For the reviewers' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class ApplicationCityDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty() nameEn!: string;
}

export class ApplicationMarketDto {
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ type: [ApplicationCityDto] }) cities!: ApplicationCityDto[];
  @ApiProperty({ type: [StoreTypeSummaryDto] }) storeTypes!: StoreTypeSummaryDto[];
}

export class ApplicationOptionsDto {
  @ApiProperty({ type: [ApplicationMarketDto] }) markets!: ApplicationMarketDto[];
}

export class RequiredDocumentDto {
  @ApiProperty({ enum: MERCHANT_DOCUMENT_TYPES }) type!: string;
  @ApiProperty({ enum: DOCUMENT_STATES }) status!: string;
}

export class OwnMerchantApplicationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) merchantId!: string;
  @ApiProperty({ enum: APPLICATION_STATES }) state!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ type: StoreTypeSummaryDto }) storeType!: StoreTypeSummaryDto;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
  @ApiProperty() cityNameAr!: string;
  @ApiProperty() cityNameEn!: string;
  @ApiProperty({ format: 'date-time' }) submittedAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) decidedAt!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'When rejected or closed' })
  reason!: string | null;
  @ApiProperty({ type: [RequiredDocumentDto] }) documents!: RequiredDocumentDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The merchant console, when the platform has an address configured',
  })
  consoleUrl!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The console signs in with email and password; null: add an email first',
  })
  signInEmail!: string | null;
  @ApiProperty() mayApplyAgain!: boolean;
}

export class ApplicationQueryDto {
  @ApiPropertyOptional({ enum: APPLICATION_STATES })
  @IsOptional()
  @IsIn(APPLICATION_STATES)
  state?: ApplicationState;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() marketId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() cityId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(STORE_TYPE_CODE) storeType?: string;
}

export class MerchantApplicationSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) merchantId!: string;
  @ApiProperty({ enum: APPLICATION_STATES }) state!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ type: StoreTypeSummaryDto }) storeType!: StoreTypeSummaryDto;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
  @ApiProperty() cityNameAr!: string;
  @ApiProperty() cityNameEn!: string;
  @ApiProperty() applicantName!: string;
  @ApiProperty({ type: String, nullable: true }) applicantPhone!: string | null;
  @ApiProperty() submittedAt!: Date;
  @ApiProperty({ type: Date, nullable: true }) decidedAt!: Date | null;
}

export class MerchantApplicationDetailDto extends MerchantApplicationSummaryDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty() addressText!: string;
  @ApiProperty({ type: StoreLocationDto }) location!: StoreLocationDto;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: String, nullable: true }) decisionReason!: string | null;
  @ApiProperty({ type: String, nullable: true }) decidedByName!: string | null;
  @ApiProperty({ type: [RequiredDocumentDto] }) documents!: RequiredDocumentDto[];
}
