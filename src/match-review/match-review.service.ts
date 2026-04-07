import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import {
  ReviewDecision,
  MatchStatus,
  MatchRoomStatus,
  ResultStatus,
} from '@prisma/client';
import {
  MatchReviewDecisionEvent,
  MatchResultConfirmedEvent,
} from '../common/events';
import { MatchGateway } from '../gateway/match.gateway';
import { CronSchedule } from '../common/constants/cron-schedule';
import { MatchRoomService } from '../match-room/match-room.service';

@Injectable()
export class MatchReviewService {
  private readonly logger = new Logger(MatchReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
    private readonly matchGateway: MatchGateway,
    private readonly matchRoomService: MatchRoomService,
  ) {}

  async getReviewQueue(params: {
    page: number;
    limit: number;
    decision?: ReviewDecision;
    sortBy?: string;
  }) {
    const { page = 1, limit = 20, decision, sortBy = 'createdAt' } = params;
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = {};
    if (decision) {
      where.decision = decision;
    }

    const [items, total] = await Promise.all([
      this.prisma.matchReview.findMany({
        where,
        include: {
          matchRoom: {
            include: {
              match: {
                select: {
                  id: true,
                  player1Id: true,
                  player2Id: true,
                  status: true,
                  scheduledDate: true,
                  league: {
                    select: {
                      id: true,
                      name: true,
                      tierType: true,
                      tiers: true,
                      gameVersion: true,
                    },
                  },
                  season: {
                    select: { id: true, name: true },
                  },
                  player1: {
                    select: {
                      id: true,
                      skillTier: true,
                      profile: { select: { displayName: true } },
                    },
                  },
                  player2: {
                    select: {
                      id: true,
                      skillTier: true,
                      profile: { select: { displayName: true } },
                    },
                  },
                  result: {
                    select: {
                      player1Score: true,
                      player2Score: true,
                      status: true,
                    },
                  },
                },
              },
              proofs: {
                select: {
                  id: true,
                  playerId: true,
                  proofType: true,
                  fileUrl: true,
                  validationStatus: true,
                  validationErrors: true,
                  isLate: true,
                  submittedAt: true,
                },
              },
              riskAssessment: true,
              streams: true,
            },
          },
          reviewer: {
            select: { id: true, profile: { select: { displayName: true } } },
          },
        },
        orderBy: { [sortBy]: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.matchReview.count({ where }),
    ]);

    return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async getPendingReviewCount() {
    return this.prisma.matchReview.count({
      where: { decision: ReviewDecision.PENDING },
    });
  }

  async createReviewEntry(matchRoomId: string, autoApproveAt?: Date) {
    const existing = await this.prisma.matchReview.findUnique({
      where: { matchRoomId },
    });
    if (existing) return existing;

    return this.prisma.matchReview.create({
      data: {
        matchRoomId,
        decision: ReviewDecision.PENDING,
        autoApproveAt: autoApproveAt ?? null,
      },
    });
  }

  async makeDecision(
    matchRoomId: string,
    reviewerId: string,
    decision: ReviewDecision,
    notes?: string,
    player1Score?: number,
    player2Score?: number,
  ) {
    const review = await this.prisma.matchReview.findUnique({
      where: { matchRoomId },
      include: {
        matchRoom: {
          select: {
            matchId: true,
            roomCode: true,
            livePlayer1Score: true,
            livePlayer2Score: true,
            match: {
              select: {
                id: true,
                leagueId: true,
                seasonId: true,
                player1Id: true,
                player2Id: true,
              },
            },
          },
        },
      },
    });

    if (!review) throw new NotFoundException('Review entry not found');

    const redecidable: ReviewDecision[] = [
      ReviewDecision.PENDING,
      ReviewDecision.INFO_REQUESTED,
      ReviewDecision.ESCALATED,
    ];
    if (!redecidable.includes(review.decision)) {
      throw new BadRequestException('Review has already been decided');
    }

    const updated = await this.prisma.matchReview.update({
      where: { matchRoomId },
      data: {
        decision,
        reviewerId,
        notes,
        reviewedAt: new Date(),
      },
    });

    const { matchRoom } = review;
    const matchId = matchRoom.matchId;

    if (decision === ReviewDecision.APPROVED) {
      const p1 = player1Score ?? matchRoom.livePlayer1Score;
      const p2 = player2Score ?? matchRoom.livePlayer2Score;

      await this.prisma.matchResult.upsert({
        where: { matchId },
        create: {
          matchId,
          player1Score: p1,
          player2Score: p2,
          submittedBy: matchRoom.match.player1Id,
          confirmedBy: reviewerId,
          status: ResultStatus.CONFIRMED,
          confirmedAt: new Date(),
        },
        update: {
          player1Score: p1,
          player2Score: p2,
          confirmedBy: reviewerId,
          status: ResultStatus.CONFIRMED,
          confirmedAt: new Date(),
        },
      });

      await this.prisma.matchRoom.update({
        where: { id: matchRoomId },
        data: { status: MatchRoomStatus.COMPLETED },
      });
      await this.prisma.match.update({
        where: { id: matchId },
        data: { status: MatchStatus.COMPLETED },
      });

      this.matchGateway.broadcastToScoresFeed('scores:result-confirmed', {
        matchId,
        player1Score: p1,
        player2Score: p2,
      });

      this.eventEmitter.emit(
        'match.result.confirmed',
        new MatchResultConfirmedEvent(
          matchId,
          matchRoom.match.leagueId ?? '',
          matchRoom.match.seasonId ?? '',
          matchRoom.match.player1Id,
          matchRoom.match.player2Id,
          p1,
          p2,
          reviewerId,
          false,
        ),
      );
    }

    if (decision === ReviewDecision.REJECTED) {
      await this.prisma.matchRoom.update({
        where: { id: matchRoomId },
        data: { status: MatchRoomStatus.COMPLETED },
      });
      await this.prisma.match.update({
        where: { id: matchId },
        data: { status: MatchStatus.COMPLETED },
      });
    }

    if (decision === ReviewDecision.INFO_REQUESTED) {
      const additionalProofDeadline = new Date(Date.now() + 24 * 60 * 60 * 1000);

      await this.prisma.matchReview.update({
        where: { matchRoomId },
        data: { additionalProofDeadline },
      });

      await this.prisma.matchRoom.update({
        where: { id: matchRoomId },
        data: { proofDeadline: additionalProofDeadline },
      });

      await this.prisma.match.update({
        where: { id: matchId },
        data: { status: MatchStatus.PENDING_PROOF },
      });
    }

    this.eventEmitter.emit(
      'match.review.decision',
      new MatchReviewDecisionEvent(
        matchRoomId,
        matchId,
        decision,
        reviewerId,
      ),
    );

    this.logger.log(
      `Review decision for room ${matchRoomId}: ${decision} by ${reviewerId}`,
    );

    return updated;
  }

  async getReviewDetail(matchRoomId: string) {
    const review = await this.prisma.matchReview.findUnique({
      where: { matchRoomId },
      include: {
        matchRoom: {
          include: {
            match: {
              include: {
                league: {
                  select: {
                    id: true,
                    name: true,
                    tierType: true,
                    tiers: true,
                    gameVersion: true,
                  },
                },
                season: {
                  select: { id: true, name: true },
                },
                player1: {
                  select: {
                    id: true,
                    skillTier: true,
                    createdAt: true,
                    profile: { select: { displayName: true } },
                  },
                },
                player2: {
                  select: {
                    id: true,
                    skillTier: true,
                    createdAt: true,
                    profile: { select: { displayName: true } },
                  },
                },
                result: true,
              },
            },
            proofs: {
              include: {
                player: {
                  select: { id: true, profile: { select: { displayName: true } } },
                },
              },
            },
            riskAssessment: true,
            streams: true,
            challenges: true,
          },
        },
        reviewer: {
          select: { id: true, profile: { select: { displayName: true } } },
        },
      },
    });

    if (!review) throw new NotFoundException('Review not found');

    const replayLinks = await this.matchRoomService.getReplayLinksForAdminMatchReview(
      matchRoomId,
      { bypassCache: false, syncTwitchVods: false },
    );

    return {
      ...review,
      matchRoom: {
        ...review.matchRoom,
        player1ReplayUrl: replayLinks?.player1ReplayUrl ?? null,
        player2ReplayUrl: replayLinks?.player2ReplayUrl ?? null,
        broadcastReplayUrl: replayLinks?.broadcastReplayUrl ?? null,
      },
    };
  }

  async refreshReplayLinksForAdmin(matchRoomId: string) {
    const review = await this.prisma.matchReview.findUnique({
      where: { matchRoomId },
      select: { id: true },
    });
    if (!review) throw new NotFoundException('Review not found');

    const replayLinks = await this.matchRoomService.getReplayLinksForAdminMatchReview(
      matchRoomId,
      { bypassCache: true, syncTwitchVods: true },
    );
    if (!replayLinks) throw new NotFoundException('Match room not found');

    return replayLinks;
  }

  @Cron(CronSchedule.EVERY_15_MINUTES)
  async autoApproveSoftFlags() {
    const now = new Date();

    const expiredReviews = await this.prisma.matchReview.findMany({
      where: {
        decision: ReviewDecision.PENDING,
        autoApproveAt: { lte: now },
      },
      include: {
        matchRoom: {
          select: {
            id: true,
            matchId: true,
            roomCode: true,
            livePlayer1Score: true,
            livePlayer2Score: true,
            match: {
              select: {
                id: true,
                player1Id: true,
                player2Id: true,
                leagueId: true,
                seasonId: true,
              },
            },
          },
        },
      },
    });

    for (const review of expiredReviews) {
      try {
        const { matchRoom } = review;
        const matchId = matchRoom.matchId;
        const p1 = matchRoom.livePlayer1Score;
        const p2 = matchRoom.livePlayer2Score;

        await this.prisma.matchReview.update({
          where: { id: review.id },
          data: {
            decision: ReviewDecision.APPROVED,
            reviewerId: null,
            notes: 'Auto-approved: no admin action within review window',
            reviewedAt: now,
          },
        });

        await this.prisma.matchResult.upsert({
          where: { matchId },
          create: {
            matchId,
            player1Score: p1,
            player2Score: p2,
            submittedBy: matchRoom.match.player1Id,
            confirmedBy: 'SYSTEM',
            status: ResultStatus.CONFIRMED,
            confirmedAt: now,
          },
          update: {
            player1Score: p1,
            player2Score: p2,
            confirmedBy: 'SYSTEM',
            status: ResultStatus.CONFIRMED,
            confirmedAt: now,
          },
        });

        await this.prisma.matchRoom.update({
          where: { id: matchRoom.id },
          data: { status: MatchRoomStatus.COMPLETED },
        });

        await this.prisma.match.update({
          where: { id: matchId },
          data: { status: MatchStatus.COMPLETED },
        });

        this.matchGateway.broadcastToScoresFeed('scores:result-confirmed', {
          matchId,
          player1Score: p1,
          player2Score: p2,
        });

        this.eventEmitter.emit(
          'match.result.confirmed',
          new MatchResultConfirmedEvent(
            matchId,
            matchRoom.match.leagueId ?? '',
            matchRoom.match.seasonId ?? '',
            matchRoom.match.player1Id,
            matchRoom.match.player2Id,
            p1,
            p2,
            'SYSTEM',
            false,
          ),
        );

        this.logger.log(
          `SOFT_FLAG auto-approved match ${matchId}: ${p1}-${p2} (review window expired)`,
        );
      } catch (err: unknown) {
        this.logger.error(
          `Failed to auto-approve soft-flagged review ${review.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (expiredReviews.length > 0) {
      this.logger.log(
        `Auto-approved ${expiredReviews.length} soft-flagged review(s)`,
      );
    }
  }
}
