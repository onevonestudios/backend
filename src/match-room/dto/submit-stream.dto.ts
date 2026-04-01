import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class SubmitStreamDto {
  @ApiProperty({
    description: 'Twitch channel or VOD URL, or YouTube watch / youtu.be URL',
    example: 'https://www.twitch.tv/yourchannel',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  @MaxLength(2048)
  streamUrl!: string;
}
