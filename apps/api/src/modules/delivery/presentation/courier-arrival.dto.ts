import { ApiProperty } from '@nestjs/swagger';

/** D-175: when the customer expects the order, for the courier. */
export class CourierArrivalDto {
  @ApiProperty() earliest!: Date;
  @ApiProperty() latest!: Date;
  @ApiProperty({ description: 'The latest time has passed and the order is still under way' })
  isLate!: boolean;
}
