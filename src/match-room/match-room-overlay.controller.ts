import {
  Controller,
  Get,
  Post,
  Param,
  Headers,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../database/prisma.service';
import { MatchRoomOverlayService } from './match-room-overlay.service';
import { response } from '../common/utils/response.util';

@ApiTags('Match Rooms')
@Controller('match-rooms')
export class MatchRoomOverlayController {
  constructor(
    private readonly overlayService: MatchRoomOverlayService,
    private readonly prisma: PrismaService,
  ) {}

  @Post(':roomCode/overlay-token')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary:
      'Issue a short-lived JWT for OBS browser source (verification overlay)',
  })
  async issueOverlayToken(
    @CurrentUser() user: { id: string },
    @Param('roomCode') roomCode: string,
  ) {
    const data = await this.overlayService.issueOverlayToken(user.id, roomCode);
    return response(data, 'Overlay token issued');
  }

  @Public()
  @Get('overlay/data')
  @ApiOperation({
    summary:
      'Public: verification code for OBS overlay (Bearer overlay JWT; no token in URL)',
  })
  @ApiBearerAuth('JWT-auth')
  async getOverlayData(@Headers('authorization') authorization?: string) {
    const raw =
      authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (!raw) {
      throw new BadRequestException(
        'Authorization Bearer token is required (overlay JWT from POST …/overlay-token)',
      );
    }
    const { roomCode, sub } = this.overlayService.verifyOverlayToken(raw);
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode },
      include: {
        match: { select: { player1Id: true, player2Id: true } },
      },
    });
    if (!room) {
      throw new BadRequestException('Room not found');
    }
    if (
      room.match.player1Id !== sub &&
      room.match.player2Id !== sub
    ) {
      throw new BadRequestException('Token no longer valid for this room');
    }
    return response(
      {
        roomCode: room.roomCode,
        verificationCode: room.verificationCode,
      },
      'Overlay data',
    );
  }
}
