import { ApiProperty } from '@nestjs/swagger';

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
