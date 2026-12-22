import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsUUID, Matches } from 'class-validator';

/** Query parameters shared by the ledger report controllers. */
export class ScopeQuery {
  @ApiProperty({ format: 'uuid' }) @IsUUID() marketId!: string;
  @ApiPropertyOptional({
    example: 'YER',
    description: 'A market has one currency; when given it must match.',
  })
  @IsOptional()
  @Matches(/^[A-Z]{3}$/)
  currency?: string;
}
export class RangeQuery extends ScopeQuery {
  @ApiProperty({ format: 'date-time', description: 'Inclusive start' })
  @IsDateString()
  from!: string;
  @ApiProperty({ format: 'date-time', description: 'Inclusive end' }) @IsDateString() to!: string;
}
export class AsOfQuery extends ScopeQuery {
  @ApiProperty({ format: 'date-time', description: 'Inclusive cutoff' })
  @IsDateString()
  asOf!: string;
}

export const CSV_OK = {
  description: 'CSV stream',
  schema: { type: 'string', format: 'binary' },
} as const;
