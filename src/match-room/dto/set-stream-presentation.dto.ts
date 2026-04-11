import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

const matchRoomSides = ['HOME', 'AWAY'] as const;
export type MatchRoomSideDto = (typeof matchRoomSides)[number];

export class SetStreamPresentationDto {
  @ApiPropertyOptional({ enum: matchRoomSides })
  @IsOptional()
  @IsIn(matchRoomSides)
  side?: MatchRoomSideDto;

  @ApiPropertyOptional({ example: '#FFFFFF' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  kitColor?: string;
}
