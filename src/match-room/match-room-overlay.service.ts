import {
  Injectable,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../database/prisma.service';

interface OverlayPayload {
  sub: string;
  roomCode: string;
  typ: 'stream_overlay';
}

@Injectable()
export class MatchRoomOverlayService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async issueOverlayToken(
    userId: string,
    roomCode: string,
  ): Promise<{ token: string; expiresInSec: number }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { roomCode: roomCode.trim().toUpperCase() },
      include: {
        match: { select: { player1Id: true, player2Id: true } },
      },
    });
    if (!room) {
      throw new BadRequestException('Room not found');
    }
    if (
      room.match.player1Id !== userId &&
      room.match.player2Id !== userId
    ) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    const token = await this.jwtService.signAsync(
      {
        sub: userId,
        roomCode: room.roomCode,
        typ: 'stream_overlay',
      } as OverlayPayload,
      { expiresIn: '2h' },
    );
    return { token, expiresInSec: 2 * 3600 };
  }

  verifyOverlayToken(token: string): OverlayPayload {
    try {
      const payload = this.jwtService.verify<OverlayPayload>(token);
      if (payload.typ !== 'stream_overlay' || !payload.roomCode || !payload.sub) {
        throw new BadRequestException('Invalid overlay token');
      }
      return payload;
    } catch {
      throw new BadRequestException('Invalid or expired overlay token');
    }
  }
}
