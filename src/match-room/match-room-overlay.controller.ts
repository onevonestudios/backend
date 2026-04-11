import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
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
      'Public: verification code for OBS overlay (requires overlay JWT as query token)',
  })
  @ApiQuery({ name: 'token', required: true })
  async getOverlayData(@Query('token') token: string | undefined) {
    if (!token?.trim()) {
      throw new BadRequestException('token query parameter is required');
    }
    const { roomCode, sub } = this.overlayService.verifyOverlayToken(token.trim());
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
