import { ApiProperty } from '@nestjs/swagger';

export class PointDto {
  @ApiProperty() lat!: number;
  @ApiProperty() lng!: number;
}
