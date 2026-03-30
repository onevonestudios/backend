import { ApiProperty } from '@nestjs/swagger';

export class EndMatchDto {
  @ApiProperty({ description: 'Room code of the active match' })
  roomCode!: string;

  @ApiProperty({ description: 'Player 1 score' })
  player1Score!: number;

  @ApiProperty({ description: 'Player 2 score' })
  player2Score!: number;
}
