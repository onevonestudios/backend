import { ApiProperty } from '@nestjs/swagger';

export class ConfirmScoreDto {
  @ApiProperty({ description: 'Player 1 final score as seen by the confirming player' })
  player1Score!: number;

  @ApiProperty({ description: 'Player 2 final score as seen by the confirming player' })
  player2Score!: number;
}
