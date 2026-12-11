import { ApiProperty } from '@nestjs/swagger';

export class CheckoutSessionDto {
  @ApiProperty({
    description:
      'The hosted payment page. Open it; do not store, log or share it. It is the only sensitive field.',
  })
  redirectUrl!: string;
  @ApiProperty({ type: Date, nullable: true, description: 'When the hosted session ends' })
  expiresAt!: Date | null;
  @ApiProperty({ format: 'uuid' }) attemptId!: string;
}

class PaymentAttemptDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() sequence!: number;
  @ApiProperty({
    enum: [
      'CREATED',
      'REQUIRES_ACTION',
      'PENDING',
      'AUTHORIZED',
      'CAPTURED',
      'FAILED',
      'EXPIRED',
      'VOIDED',
      'UNKNOWN',
    ],
  })
  status!: string;
  @ApiProperty({ type: Date, nullable: true }) sessionExpiresAt!: Date | null;
  @ApiProperty({ type: String, nullable: true, description: 'A short code, never provider text' })
  failureCode!: string | null;
}

export class OnlinePaymentDto {
  @ApiProperty({ format: 'uuid' }) paymentId!: string;
  @ApiProperty({
    enum: [
      'PENDING',
      'REQUIRES_ACTION',
      'AUTHORIZED',
      'CAPTURED',
      'FAILED',
      'EXPIRED',
      'VOIDED',
      'UNKNOWN',
    ],
    description:
      'Server truth only: a success page in the browser never changes it (it follows the provider)',
  })
  status!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Minor units, as a string' }) amountMinor!: string;
  @ApiProperty({ description: 'Minor units, as a string' }) capturedMinor!: string;
  @ApiProperty({ type: Date, nullable: true }) paymentDeadline!: Date | null;
  @ApiProperty() attemptsRemaining!: number;
  @ApiProperty({ type: PaymentAttemptDto, nullable: true }) attempt!: PaymentAttemptDto | null;
}
