import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUUID, Length } from 'class-validator';
import { MESSAGE_MAX } from '../domain/courier-contact.js';

export class CourierContactDto {
  @ApiProperty({ type: String, nullable: true, description: 'First name; null when hidden' })
  name!: string | null;
  @ApiProperty({ enum: ['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT'] }) vehicleType!: string;
  @ApiProperty({ type: String, nullable: true, description: 'null: calls are off here' })
  phone!: string | null;
  @ApiProperty({ description: 'Whether messages can be sent' }) chat!: boolean;
  @ApiProperty({ type: 'integer', description: 'Messages from the courier not seen yet' })
  unread!: number;
}

export class DeliveryChatDto {
  @ApiProperty({ description: 'Whether messages can be sent' }) chat!: boolean;
  @ApiProperty({ type: 'integer', description: 'Messages from the customer not seen yet' })
  unread!: number;
}

export class DeliveryMessageDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() mine!: boolean;
  @ApiProperty() body!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ description: 'The other side has opened it' }) seen!: boolean;
}

export class DeliveryMessagesDto {
  @ApiProperty({ description: 'false: the delivery ended, the courier changed or chat is off' })
  open!: boolean;
  @ApiProperty({ type: [DeliveryMessageDto], description: 'Oldest first' })
  messages!: DeliveryMessageDto[];
}

export class SendDeliveryMessageDto {
  // Twice the limit: the exact count is of characters, after trimming, in the domain.
  @ApiProperty({ minLength: 1, maxLength: MESSAGE_MAX })
  @IsString()
  @Length(1, MESSAGE_MAX * 2)
  body!: string;
}

export class DeliveryMessagesSeenDto {
  @ApiProperty({ format: 'uuid', description: 'The newest message the screen shows' })
  @IsUUID()
  lastMessageId!: string;
}

export class StaffDeliveryMessageDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['CUSTOMER', 'COURIER'] }) author!: string;
  @ApiProperty({ format: 'uuid', description: 'The courier of this conversation' })
  courierId!: string;
  @ApiProperty({ type: String, nullable: true, description: 'null: erased after its period' })
  body!: string | null;
  @ApiProperty() createdAt!: Date;
}
