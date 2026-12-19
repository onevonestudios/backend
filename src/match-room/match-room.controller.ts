import {
  Controller,
  Post,
  Patch,
  Get,
  Body,
  Param,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { User } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { MatchRoomService } from './match-room.service';
import { MatchRoomNudgeService } from './match-room-nudge.service';
import { MatchRoomDisconnectService } from './match-room-disconnect.service';
import { JoinRoomDto } from './dto/join-room.dto';
import { EndMatchDto } from './dto/end-match.dto';
import { ConfirmScoreDto } from './dto/confirm-score.dto';
import { SubmitStreamDto } from './dto/submit-stream.dto';
import { ActivateStreamDto } from './dto/activate-stream.dto';
import { ConfirmTeamDto } from './dto/confirm-team.dto';
import { KickoffDto, SetStreamPresentationDto } from './dto/set-stream-presentation.dto';
import { response } from '../common/utils/response.util';

@ApiTags('Match Rooms')
@Controller('match-rooms')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class MatchRoomController {
  constructor(
    private readonly matchRoomService: MatchRoomService,
    private readonly matchRoomNudgeService: MatchRoomNudgeService,
    private readonly matchRoomDisconnectService: MatchRoomDisconnectService,
  ) {}

  @Post('join')
  @ApiOperation({ summary: 'Join a match room by room code' })
  async joinRoom(
    @CurrentUser() user: { id: string },
    @Body() dto: JoinRoomDto,
  ) {
    const result = await this.matchRoomService.joinRoom(dto.roomCode, user.id);
    return response(result, 'Joined room');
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

  @Post(':roomCode/confirm-score')
  @ApiOperation({
    summary: 'Confirm the final score after match ends (mutual score agreement)',
  })
  async confirmScore(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
    @Body() dto: ConfirmScoreDto,
  ) {
    const result = await this.matchRoomService.confirmScoreForRoom(
      roomCode,
      user.id,
      dto.player1Score,
      dto.player2Score,
    );
    return response(result, 'Score confirmation recorded');
  }

  @Get('match/:matchId')
  @ApiOperation({ summary: 'Get match room by match ID' })
  async getRoomByMatch(@Param('matchId') matchId: string) {
    const room = await this.matchRoomService.getRoomByMatchId(matchId);
    return response(room, 'Room details');
  }

  @Post('ensure/:matchId')
  @ApiOperation({
    summary:
      'Ensure a room exists for a match (creates on demand when within join window)',
  })
  async ensureRoomForMatch(
    @CurrentUser() user: { id: string },
    @Param('matchId') matchId: string,
  ) {
    const room = await this.matchRoomService.ensureRoomForMatch(
      matchId,
      user.id,
    );
    return response(room, 'Room ensured');
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':roomCode/stream-gate')
  @ApiOperation({
    summary: 'Probe Twitch/YouTube live state and stream kickoff gate (poll while pre-match)',
    description:
      'Public: works without auth. Verification code is only included when a valid JWT belongs to a player in this match.',
  })
  async getStreamGate(
    @Param('roomCode') roomCode: string,
    @CurrentUser() user?: User,
  ) {
    const snapshot = await this.matchRoomService.getStreamGateSnapshot(
      roomCode,
      user?.id ?? null,
    );
    return response(snapshot, 'Stream gate status');
  }

  @Post(':roomCode/stream-activation')
  @ApiOperation({
    summary: 'Activate Twitch or YouTube for this match (one stable live stream is required)',
  })
  async activateStream(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
    @Body() dto: ActivateStreamDto,
  ) {
    const result = await this.matchRoomService.activateStreamForRoom(
      roomCode,
      user.id,
      dto.platform,
    );
    return response(result, 'Stream destination activated');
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

  @Post(':roomCode/cancel')
  @ApiOperation({
    summary:
      'FC Mobile: cancel an unstarted match so neither player is stuck waiting',
  })
  async cancelUnstartedMatch(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
  ) {
    const result = await this.matchRoomService.cancelUnstartedMatch(
      roomCode,
      user.id,
    );
    return response(result, 'Match cancelled');
  }

  @Post(':roomCode/start')
  @ApiOperation({
    summary:
      'Start the match (FC Mobile requires a confirmed lobby and one live stream; console requires stability)',
  })
  async startMatch(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
    @Body() dto: KickoffDto = {},
  ) {
    const result = await this.matchRoomService.startMatch(roomCode, user.id, dto.mobileLobbyRevision);
    return response(result, 'Match started');
  }

  @Post(':roomCode/refresh-replays')
  @ApiOperation({
    summary:
      'Re-resolve Twitch channel streams to VOD replay URLs (after the broadcast ends)',
  })
  async refreshStreamReplays(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
  ) {
    const room = await this.matchRoomService.refreshStreamReplays(
      roomCode,
      user.id,
    );
    return response(room, 'Replay links refreshed');
  }

  @Post(':roomCode/confirm-team')
  @ApiOperation({
    summary:
      'Confirm detected club key for this league season (team-mapping trust signal)',
  })
  async confirmTeam(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
    @Body() dto: ConfirmTeamDto,
  ) {
    const result = await this.matchRoomService.confirmTeamForRoom(
      roomCode,
      user.id,
      dto.clubKey,
    );
    return response(result, 'Team selection saved');
  }

  @Patch(':roomCode/stream-presentation')
  @ApiOperation({
    summary: 'Set HOME/AWAY side and optional kit color before kickoff (stream overlay context)',
  })
  async setStreamPresentation(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
    @Body() dto: SetStreamPresentationDto,
  ) {
    const result = await this.matchRoomService.setStreamPresentationForRoom(
      roomCode,
      user.id,
      { side: dto.side, kitColor: dto.kitColor, mobileLobbyRevision: dto.mobileLobbyRevision },
    );
    return response(result, 'Stream presentation updated');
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

  @Post(':roomCode/nudge')
  @ApiOperation({
    summary:
      'Nudge the opponent (in-app notification + realtime push). Rate-limited per sender + room.',
    description:
      'When the response includes `sent: false` the caller is in cooldown — `retryAfterSeconds` is the wait time. UI should disable the button for that many seconds.',
  })
  async nudgeOpponent(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
  ) {
    const result = await this.matchRoomNudgeService.nudgeOpponent(
      roomCode,
      user.id,
    );
    return response(result, result.sent ? 'Opponent nudged' : 'Nudge on cooldown');
  }

  @Post(':roomCode/report-disconnect')
  @ApiOperation({
    summary:
      'Report a mid-match disconnect. Returns the platform policy decision (replay vs VOD-derive) along with the next-action set the room UI should render.',
    description:
      'Before 70 minutes of wall-clock elapsed from kickoff, players are offered replay, reschedule, or manual review. At or after 70 minutes, VOD analysis is automatically enqueued and the platform commits to a derived final score (with manual review fallback when the VOD score isn’t confident enough). Idempotent — re-reporting returns the existing decision without double-counting.',
  })
  async reportDisconnect(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
    @Body() body: { reason?: string | null } = {},
  ) {
    const result = await this.matchRoomDisconnectService.reportDisconnect(
      roomCode,
      user.id,
      body.reason ?? null,
    );
    return response(result, 'Disconnect reported');
  }

  @Get(':roomCode')
  @ApiOperation({ summary: 'Get match room details by room code' })
  async getRoom(
    @Param('roomCode') roomCode: string,
    @CurrentUser() user: { id: string },
  ) {
    const room = await this.matchRoomService.getRoomByCode(roomCode, user.id);
    return response(room, 'Room details');
  }
}
