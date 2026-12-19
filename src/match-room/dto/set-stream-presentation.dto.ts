import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

const matchRoomSides = ['HOME', 'AWAY'] as const;
export type MatchRoomSideDto = (typeof matchRoomSides)[number];

export class KickoffDto {
  @ApiPropertyOptional({ description: 'Current confirmed FC Mobile invitation revision' })
  @IsOptional()
  @IsInt()
  @Min(1)
  mobileLobbyRevision?: number;
}

export class SetStreamPresentationDto extends KickoffDto {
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
