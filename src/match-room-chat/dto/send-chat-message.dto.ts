import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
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

/**
 * Multipart payload for the image-upload chat endpoints. The image file is
 * received via `@UploadedFile()`; this DTO carries the optional caption.
 */
export class SendChatImageDto {
  @ApiPropertyOptional({
    description: 'Optional caption sent with the image attachment.',
    maxLength: MATCH_ROOM_CHAT_MAX_LENGTH,
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(MATCH_ROOM_CHAT_MAX_LENGTH, {
    message: `Caption must be at most ${MATCH_ROOM_CHAT_MAX_LENGTH} characters`,
  })
  text?: string;
}
