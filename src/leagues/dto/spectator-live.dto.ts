import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class PostSpectatorChatDto {
  @IsIn(['TEXT', 'EMOJI'])
  kind!: 'TEXT' | 'EMOJI';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  text?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  emoji?: string;
}

export class PostSpectatorPollVoteDto {
  @IsIn(['PLAYER1', 'PLAYER2'])
  choice!: 'PLAYER1' | 'PLAYER2';
}
