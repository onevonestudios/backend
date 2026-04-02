import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class ActivateStreamDto {
  @ApiProperty({ enum: ['TWITCH', 'YOUTUBE'], example: 'TWITCH' })
  @IsIn(['TWITCH', 'YOUTUBE'])
  platform!: 'TWITCH' | 'YOUTUBE';
}
