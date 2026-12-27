import { ApiProperty } from '@nestjs/swagger';

/** Figures shown to a store and to staff alike. */
export class SalesCurrencyDto {
  @ApiProperty({ example: 'YER' }) code!: string;
  @ApiProperty({ type: 'integer' }) exponent!: number;
}

export class SalesTotalsDto {
  @ApiProperty({ type: 'integer', description: 'Orders placed, whatever became of them' })
  placed!: number;
  @ApiProperty({ type: 'integer' }) delivered!: number;
  @ApiProperty({ type: 'integer', description: 'The store said no' }) rejected!: number;
  @ApiProperty({ type: 'integer', description: 'The store did not answer in time' })
  unanswered!: number;
  @ApiProperty({ type: 'integer' }) cancelled!: number;
  @ApiProperty({ type: 'integer', description: 'The courier could not deliver it' })
  notDelivered!: number;
  @ApiProperty({ type: 'integer', description: 'Still under way' }) open!: number;
  @ApiProperty({
    description:
      'Goods of delivered orders after the store’s own offers; without delivery fees, commission and later refunds',
  })
  salesMinor!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Null without a delivered order' })
  averageOrderMinor!: string | null;
  @ApiProperty({ description: 'What the store’s own offers took off delivered orders' })
  ownOffersMinor!: string;
  @ApiProperty({ type: 'integer', nullable: true, description: 'Average, placed to accepted' })
  answerSeconds!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, description: 'Average, started to ready' })
  prepareSeconds!: number | null;
}

export class SalesDayDto {
  @ApiProperty({ format: 'date', description: 'A calendar day on the clock the answer names' })
  date!: string;
  @ApiProperty({ type: 'integer' }) placed!: number;
  @ApiProperty({ type: 'integer' }) delivered!: number;
  @ApiProperty() salesMinor!: string;
}

export class SalesHourDto {
  @ApiProperty({ type: 'integer', minimum: 0, maximum: 23 }) hour!: number;
  @ApiProperty({ type: 'integer' }) placed!: number;
}

export class SalesProductDto {
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) nameAr!: string | null;
  @ApiProperty({ type: 'integer', description: 'Units in delivered orders' }) quantity!: number;
  @ApiProperty() salesMinor!: string;
}
