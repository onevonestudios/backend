import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { MatchRoomService } from './match-room.service';
import { JoinRoomDto } from './dto/join-room.dto';
import { EndMatchDto } from './dto/end-match.dto';
import { SubmitStreamDto } from './dto/submit-stream.dto';
import { response } from '../common/utils/response.util';

@ApiTags('Match Rooms')
@Controller('match-rooms')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class MatchRoomController {
  constructor(private readonly matchRoomService: MatchRoomService) {}

  @Post('join')
  @ApiOperation({ summary: 'Join a match room by room code' })
  async joinRoom(
    @CurrentUser() user: { id: string },
    @Body() dto: JoinRoomDto,
  ) {
    const result = await this.matchRoomService.joinRoom(dto.roomCode, user.id);
    return response(result, 'Joined room');
  }

  @Post(':roomCode/leave')
  @ApiOperation({ summary: 'Leave a match room before the match starts' })
  async leaveRoom(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
  ) {
    const result = await this.matchRoomService.leaveRoom(roomCode, user.id);
    return response(result, 'Left room');
  }

  @Post(':roomCode/start')
  @ApiOperation({ summary: 'Start the match (both players must have joined)' })
  async startMatch(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
  ) {
    const result = await this.matchRoomService.startMatch(roomCode, user.id);
    return response(result, 'Match started');
  }

  @Post(':roomCode/stream')
  @ApiOperation({
    summary: 'Submit a Twitch or YouTube stream URL for this match room',
  })
  async submitStream(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
    @Body() dto: SubmitStreamDto,
  ) {
    const result = await this.matchRoomService.submitStreamForRoom(
      roomCode,
      user.id,
      dto.streamUrl,
    );
    return response(result, 'Stream submitted');
  }

  @Post('end')
  @ApiOperation({ summary: 'End the match and open proof submission window' })
  async endMatch(
    @CurrentUser() user: { id: string },
    @Body() dto: EndMatchDto,
  ) {
    const result = await this.matchRoomService.endMatch(
      dto.roomCode,
      user.id,
      dto.player1Score,
      dto.player2Score,
    );
    return response(result, 'Match ended');
  }

  @Get(':roomCode')
  @ApiOperation({ summary: 'Get match room details by room code' })
  async getRoom(@Param('roomCode') roomCode: string) {
    const room = await this.matchRoomService.getRoomByCode(roomCode);
    return response(room, 'Room details');
  }

  @Get('match/:matchId')
  @ApiOperation({ summary: 'Get match room by match ID' })
  async getRoomByMatch(@Param('matchId') matchId: string) {
    const room = await this.matchRoomService.getRoomByMatchId(matchId);
    return response(room, 'Room details');
  }
}
