import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class ListChatMessagesDto {
  @ApiPropertyOptional({
    description: 'Max number of messages to return (most recent first, returned in chronological order).',
    minimum: 1,
    maximum: 100,
    default: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    description: 'Message id to paginate before (loads older messages).',
  })
  @IsOptional()
  @IsString()
  before?: string;
}
