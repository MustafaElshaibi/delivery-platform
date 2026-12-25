import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

const STATES = ['NO_LIMIT', 'OK', 'WARNING', 'OVER'];

export class StoreAccountDto {
  @ApiProperty() currency!: string;
  @ApiProperty() exponent!: number;
  @ApiProperty({ description: 'What the store owes the platform, minor units; never negative.' })
  debtMinor!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Null: no limit is set.' })
  limitMinor!: string | null;
  @ApiProperty({ type: Number, nullable: true })
  warnAtPercent!: number | null;
  @ApiProperty({ enum: STATES })
  state!: string;
}

export class AdminStoreAccountDto extends StoreAccountDto {
  @ApiProperty({
    enum: ['MARKET', 'MERCHANT'],
    nullable: true,
    description: 'Source of the limit.',
  })
  limitScope!: string | null;
  @ApiProperty({ description: 'Whether a branch delivers with the store’s own couriers.' })
  usesOwnCouriers!: boolean;
}

export class MerchantStoreAccountDto {
  @ApiProperty({
    description: 'At the limit with a branch using its own couriers: orders with them are limited.',
  })
  orderingLimited!: boolean;
  @ApiProperty({ description: 'Whether a branch delivers with the store’s own couriers.' })
  usesOwnCouriers!: boolean;
  @ApiProperty({
    type: StoreAccountDto,
    nullable: true,
    description: 'Amounts; only for members who may see statements, otherwise null.',
  })
  account!: StoreAccountDto | null;
}

export class StoreDebtsQuery {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  marketId!: string;
}

export class StoreDebtorDto {
  @ApiProperty({ format: 'uuid' }) merchantId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() debtMinor!: string;
  @ApiProperty({ type: String, nullable: true })
  limitMinor!: string | null;
  @ApiProperty({ enum: ['MARKET', 'MERCHANT'], nullable: true })
  limitScope!: string | null;
  @ApiProperty({ enum: STATES })
  state!: string;
  @ApiProperty() usesOwnCouriers!: boolean;
}

export class StoreDebtsDto {
  @ApiProperty() currency!: string;
  @ApiProperty() exponent!: number;
  @ApiProperty({ type: String, nullable: true, description: 'Null: the market has no limit.' })
  marketLimitMinor!: string | null;
  @ApiProperty({ description: 'Stores that owe something; `items` holds the largest 100 at most.' })
  total!: number;
  @ApiProperty({ type: [StoreDebtorDto] })
  items!: StoreDebtorDto[];
}
