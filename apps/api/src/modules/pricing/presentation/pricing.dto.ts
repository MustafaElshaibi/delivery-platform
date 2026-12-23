import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  COMMISSION_SCOPES,
  DELIVERY_FEE_SCOPES,
  PRICING_SCOPES,
} from '../domain/rule-selection.js';

const MINOR = /^[0-9]{1,16}$/;

class RuleBaseDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Id of the store, merchant, area, city or market (CATEGORY: the market)',
  })
  @IsUUID()
  scopeId!: string;
  @ApiPropertyOptional({ description: 'Default now; never in the past' })
  @IsOptional()
  @IsDateString()
  validFrom?: string;
  @ApiPropertyOptional({
    description: 'Illustrative development value; refused and never used in production',
  })
  @IsOptional()
  @IsBoolean()
  fixture?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  note?: string | null;
}

export class CreateDeliveryFeeRuleDto extends RuleBaseDto {
  @ApiProperty({
    enum: DELIVERY_FEE_SCOPES,
    description: 'Precedence: STORE > MERCHANT > ZONE_PAIR > SERVICE_AREA > CITY > MARKET',
  })
  @IsIn(DELIVERY_FEE_SCOPES)
  scope!: (typeof DELIVERY_FEE_SCOPES)[number];
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: "ZONE_PAIR only: the branch's zone (scopeId is the customer's zone)",
  })
  @IsOptional()
  @IsUUID()
  originAreaId?: string | null;

  @ApiProperty({ example: '50000', description: 'Minor units of the market currency' })
  @Matches(MINOR)
  deliveryFeeMinor!: string;
}

export class CreateCommissionRuleDto extends RuleBaseDto {
  @ApiProperty({
    enum: COMMISSION_SCOPES,
    description: 'Precedence: STORE > MERCHANT > SERVICE_AREA > CITY > CATEGORY > MARKET',
  })
  @IsIn(COMMISSION_SCOPES)
  scope!: (typeof COMMISSION_SCOPES)[number];
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'CATEGORY scope only: the code of an active store type',
  })
  @IsOptional()
  @IsString()
  @Length(2, 32)
  storeKind?: string | null;
  @ApiPropertyOptional({
    description: 'Temporary rate: needs validUntil; wins over the standard rate of its scope',
  })
  @IsOptional()
  @IsBoolean()
  promotional?: boolean;
  @ApiPropertyOptional({ description: 'Promotions only: when the temporary rate ends' })
  @IsOptional()
  @IsDateString()
  validUntil?: string;

  @ApiProperty({ enum: ['PERCENTAGE', 'FIXED'] })
  @IsIn(['PERCENTAGE', 'FIXED'])
  strategy!: 'PERCENTAGE' | 'FIXED';
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'PERCENTAGE: basis points 0–10000',
  })
  @ValidateIf((o: CreateCommissionRuleDto) => o.strategy === 'PERCENTAGE')
  @IsInt()
  @Min(0)
  @Max(10000)
  rateBps?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'FIXED: minor units' })
  @ValidateIf((o: CreateCommissionRuleDto) => o.strategy === 'FIXED')
  @Matches(MINOR)
  fixedMinor?: string | null;
}

export class RuleDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['DELIVERY_FEE', 'COMMISSION'] }) kind!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ enum: PRICING_SCOPES }) scope!: string;
  @ApiProperty({ format: 'uuid' }) scopeId!: string;
  @ApiProperty() version!: number;
  @ApiPropertyOptional() deliveryFeeMinor?: string;
  @ApiPropertyOptional({ enum: ['PERCENTAGE', 'FIXED'] }) strategy?: string;
  @ApiPropertyOptional({ type: Number, nullable: true }) rateBps?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true }) fixedMinor?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) storeKind?: string | null;
  @ApiPropertyOptional() promotional?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true }) originAreaId?: string | null;
  @ApiProperty() validFrom!: Date;
  @ApiProperty({ type: Date, nullable: true }) validUntil!: Date | null;
  @ApiProperty() fixture!: boolean;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
}

class LevelRuleDto extends RuleDto {
  @ApiProperty({ enum: ['CURRENT', 'SHADOWED', 'SCHEDULED', 'ENDED'] }) state!: string;
}

class CommissionLevelDto {
  @ApiProperty({ enum: PRICING_SCOPES }) scope!: string;
  @ApiProperty({ format: 'uuid' }) scopeId!: string;
  @ApiProperty({ description: "This level supplies the branch's commission now" })
  applies!: boolean;
  @ApiProperty({ type: [LevelRuleDto] }) rules!: LevelRuleDto[];
}

class AreaOverrideDto {
  @ApiProperty({ format: 'uuid' }) serviceAreaId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: RuleDto }) rule!: RuleDto;
}

export class EffectiveCommissionDto {
  @ApiProperty({ format: 'uuid' }) storeId!: string;
  @ApiProperty({ description: 'Store type code' }) storeKind!: string;
  @ApiProperty({ format: 'uuid' }) merchantId!: string;
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty({ type: String, nullable: true }) serviceAreaId!: string | null;
  @ApiProperty({ type: RuleDto, nullable: true }) effective!: RuleDto | null;
  @ApiProperty({ type: [CommissionLevelDto], description: 'Most specific first' })
  levels!: CommissionLevelDto[];
  @ApiProperty({
    type: [AreaOverrideDto],
    description: "Areas of the branch's city that have their own rule",
  })
  areaOverrides!: AreaOverrideDto[];
}

class ScopeCityDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty() nameAr!: string;
}

class ScopeAreaDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
}

class ScopeMerchantDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

class ScopeStoreTypeDto {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() nameAr!: string;
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] }) status!: string;
}

class ScopeStoreDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() merchantName!: string;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
}

export class PricingScopeOptionsDto {
  @ApiProperty({ type: [ScopeStoreTypeDto] }) storeTypes!: ScopeStoreTypeDto[];
  @ApiProperty({ format: 'uuid' }) marketId!: string;
  @ApiProperty() marketName!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() currencyExponent!: number;
  @ApiProperty({ type: [ScopeCityDto] }) cities!: ScopeCityDto[];
  @ApiProperty({ type: [ScopeAreaDto] }) areas!: ScopeAreaDto[];
  @ApiProperty({ type: [ScopeMerchantDto] }) merchants!: ScopeMerchantDto[];
  @ApiProperty({ type: [ScopeStoreDto] }) stores!: ScopeStoreDto[];
}
