import { ApiProperty } from '@nestjs/swagger';

/** The answer of a write that has nothing to return. */
export class OkDto {
  @ApiProperty({ example: 'ok' }) status!: string;
}
