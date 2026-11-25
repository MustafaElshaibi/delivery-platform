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
import { PRICING_SCOPES } from '../domain/rule-selection.js';

const MINOR = /^[0-9]{1,16}$/;

class RuleBaseDto {
  @ApiProperty({
    enum: PRICING_SCOPES,
    description: 'Precedence: STORE > MERCHANT > SERVICE_AREA > CITY > MARKET',
  })
  @IsIn(PRICING_SCOPES)
  scope!: (typeof PRICING_SCOPES)[number];
  @ApiProperty({ format: 'uuid', description: 'Id of the store, merchant, area, city or market' })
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
  @ApiProperty({ example: '50000', description: 'Minor units of the market currency' })
  @Matches(MINOR)
  deliveryFeeMinor!: string;
}

export class CreateCommissionRuleDto extends RuleBaseDto {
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
  @ApiProperty() validFrom!: Date;
  @ApiProperty({ type: Date, nullable: true }) validUntil!: Date | null;
  @ApiProperty() fixture!: boolean;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
}
