import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

export class ConfirmTeamDto {
  @ApiProperty({ example: 'real_madrid' })
  @IsString()
  @MinLength(2)
  clubKey!: string;
}
