import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ReanalyzeVodDto {
  /** When set, VOD analysis runs only on Twitch/YouTube streams owned by this player in the room. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  targetPlayerId?: string | null;
}
