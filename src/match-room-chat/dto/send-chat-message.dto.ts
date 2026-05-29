import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';

export const MATCH_ROOM_CHAT_MAX_LENGTH = 2000;

export class SendChatMessageDto {
  @ApiProperty({
    description: 'Chat message text.',
    maxLength: MATCH_ROOM_CHAT_MAX_LENGTH,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: 'Message cannot be empty' })
  @MaxLength(MATCH_ROOM_CHAT_MAX_LENGTH, {
    message: `Message must be at most ${MATCH_ROOM_CHAT_MAX_LENGTH} characters`,
  })
  text!: string;
}
