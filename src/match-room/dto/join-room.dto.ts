import { ApiProperty } from '@nestjs/swagger';

export class JoinRoomDto {
  @ApiProperty({ description: '6-character alphanumeric room code' })
  roomCode!: string;
}
