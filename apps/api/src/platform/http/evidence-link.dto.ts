import { ApiProperty } from '@nestjs/swagger';

/** A short-lived signed link to a private evidence file. */
export class EvidenceLinkDto {
  @ApiProperty() url!: string;
  @ApiProperty() expiresAt!: Date;
}
