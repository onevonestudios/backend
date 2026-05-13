import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ReviewDecision } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { AnalyticsService } from '../analytics/analytics.service';
import { SubmitMatchRoomFeedbackDto } from './dto/submit-match-room-feedback.dto';

export type MatchRoomFeedbackPayload = {
  eligible: boolean;
  submitted: boolean;
};

type RoomLike = {
  id: string;
  matchEndedAt: Date | string | null;
  proofs: { playerId: string }[];
  review?: { decision: string } | null;
  match: { id: string; player1Id: string; player2Id: string };
};

@Injectable()
export class MatchRoomFeedbackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly analytics: AnalyticsService,
  ) {}

  isEnabled(): boolean {
    return this.configService.get('MATCH_ROOM_FEEDBACK_ENABLED');
  }

  async computeForRoomPayload(
    room: RoomLike,
    viewerUserId: string,
  ): Promise<MatchRoomFeedbackPayload> {
    const isInfoRequested = room.review?.decision === ReviewDecision.INFO_REQUESTED;
    const isParticipant =
      room.match.player1Id === viewerUserId || room.match.player2Id === viewerUserId;
    const hasMyProof =
      !isInfoRequested && (room.proofs?.some((p) => p.playerId === viewerUserId) ?? false);
    const eligible = Boolean(room.matchEndedAt) && isParticipant && hasMyProof;

    if (!eligible) {
      return { eligible: false, submitted: false };
    }

    const row = await this.prisma.matchRoomFeedback.findUnique({
      where: {
        matchRoomId_playerId: {
          matchRoomId: room.id,
          playerId: viewerUserId,
        },
      },
      select: { id: true },
    });

    return { eligible: true, submitted: Boolean(row) };
  }

  async submit(userId: string, dto: SubmitMatchRoomFeedbackDto) {
    if (!this.isEnabled()) {
      throw new ForbiddenException('Match room feedback is not available.');
    }

    const room = await this.prisma.matchRoom.findUnique({
      where: { id: dto.matchRoomId },
      include: {
        proofs: { select: { playerId: true } },
        review: { select: { decision: true } },
        match: { select: { id: true, player1Id: true, player2Id: true } },
      },
    });

    if (!room) {
      throw new NotFoundException('Match room not found');
    }

    const isParticipant =
      room.match.player1Id === userId || room.match.player2Id === userId;
    if (!isParticipant) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    if (!room.matchEndedAt) {
      throw new BadRequestException('Match has not ended yet');
    }

    const isInfoRequested = room.review?.decision === ReviewDecision.INFO_REQUESTED;
    const hasMyProof =
      !isInfoRequested && room.proofs.some((p) => p.playerId === userId);
    if (!hasMyProof) {
      throw new BadRequestException('Submit proof before leaving feedback');
    }

    const existing = await this.prisma.matchRoomFeedback.findUnique({
      where: {
        matchRoomId_playerId: {
          matchRoomId: room.id,
          playerId: userId,
        },
      },
    });
    if (existing) {
      return { submitted: true, duplicate: true as const };
    }

    const quickTags = dto.quickTags?.length ? [...new Set(dto.quickTags)] : [];

    await this.prisma.matchRoomFeedback.create({
      data: {
        matchRoomId: room.id,
        playerId: userId,
        matchId: room.match.id,
        overallRating: dto.overallRating,
        wouldRecommend: dto.wouldRecommend,
        whatWorked: dto.whatWorked?.trim() || null,
        whatToImprove: dto.whatToImprove?.trim() || null,
        quickTags,
      },
    });

    this.analytics.capture(userId, 'Match Room Feedback Submitted', {
      matchRoomId: room.id,
      matchId: room.match.id,
    });

    return { submitted: true, duplicate: false as const };
  }
}
