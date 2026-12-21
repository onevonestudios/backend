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
  Prisma,
  ReviewDecision,
  MatchStatus,
  MatchRoomStatus,
  ResultStatus,
  RiskAction,
} from '@prisma/client';
import {
  MatchReviewDecisionEvent,
  MatchResultConfirmedEvent,
} from '../common/events';
import { MatchGateway } from '../gateway/match.gateway';
import { CronSchedule } from '../common/constants/cron-schedule';
import { MatchRoomService } from '../match-room/match-room.service';
import { RiskScoringService } from '../risk-scoring/risk-scoring.service';
import {
  RiskAssessmentOutcomeService,
  SOFT_FLAG_AUTO_APPROVE_DELAY_MS,
} from './risk-assessment-outcome.service';
import { VodAnalysisQueueService } from '../match-proof/vod-analysis-queue.service';
import { VodAuthoritativeScoresService } from '../match-proof/vod-authoritative-scores.service';
import { VodPipelineGateService } from '../match-proof/vod-pipeline-gate.service';
import { mobileReviewAdvisory } from './mobile-review-advisory';
import { FC_MOBILE_GAME_VERSION } from '../fc-mobile/fc-mobile.helpers';

/** Same `matchRoom` graph as legacy `getReviewDetail` (proofs, streams, risk, VOD, etc.). */
const ADMIN_PIPELINE_MATCH_ROOM_INCLUDE = {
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
  vodAnalysisJobs: {
    orderBy: { updatedAt: 'desc' },
    take: 1,
  },
  teamDetectionResults: {
    select: {
      userId: true,
      detectedClubKey: true,
      confidence: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
  },
} as const;

/** Wait after match end before recovery so the proof listener can run first. */
const STUCK_RISK_PIPELINE_GRACE_MS = 90_000;

@Injectable()
export class MatchReviewService {
  private readonly logger = new Logger(MatchReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
    private readonly matchGateway: MatchGateway,
    private readonly matchRoomService: MatchRoomService,
    private readonly riskScoringService: RiskScoringService,
    private readonly riskAssessmentOutcome: RiskAssessmentOutcomeService,
    private readonly vodAnalysisQueue: VodAnalysisQueueService,
    private readonly vodAuthoritativeScores: VodAuthoritativeScoresService,
    private readonly vodPipelineGate: VodPipelineGateService,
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
              vodAnalysisJobs: {
                orderBy: { updatedAt: 'desc' },
                take: 1,
              },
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
    const reviewInclude = {
      matchRoom: {
        select: {
          mobileStreamEvidence: true,
          mobileEvidenceMode: true,
          matchEndedAt: true,
          scoreConfirmationDeadline: true,
          player1ScoreConfirmedAt: true,
          player2ScoreConfirmedAt: true,
          vodAnalysisJobs: { select: { status: true } },
          matchId: true,
          roomCode: true,
          livePlayer1Score: true,
          livePlayer2Score: true,
          match: {
            select: {
              id: true,
              league: { select: { gameVersion: true } },
              leagueId: true,
              seasonId: true,
              player1Id: true,
              player2Id: true,
            },
          },
        },
      },
    } as const;

    let review = await this.prisma.matchReview.findUnique({
      where: { matchRoomId },
      include: reviewInclude,
    });

    if (!review) {
      if (decision !== ReviewDecision.APPROVED) {
        throw new BadRequestException(
          'No review entry exists for this match room. Record an official result by approving with scores, or wait until the match enters the review queue for other decisions.',
        );
      }
      await this.createReviewEntry(matchRoomId);
      review = await this.prisma.matchReview.findUnique({
        where: { matchRoomId },
        include: reviewInclude,
      });
      if (!review) {
        throw new NotFoundException('Review entry could not be created');
      }
    }

    const redecidable: ReviewDecision[] = [
      ReviewDecision.PENDING,
      ReviewDecision.INFO_REQUESTED,
      ReviewDecision.ESCALATED,
    ];
    if (!redecidable.includes(review.decision)) {
      throw new BadRequestException('Review has already been decided');
    }

    const { matchRoom } = review;
    const matchId = matchRoom.matchId;
    const mobile = matchRoom.mobileStreamEvidence != null || matchRoom.mobileEvidenceMode === 'LIVE_STREAM' ||
      matchRoom.match.league?.gameVersion === FC_MOBILE_GAME_VERSION;
    if (mobile && decision === ReviewDecision.APPROVED) {
      if (
        matchRoom.scoreConfirmationDeadline &&
        matchRoom.scoreConfirmationDeadline > new Date() &&
        (!matchRoom.player1ScoreConfirmedAt || !matchRoom.player2ScoreConfirmedAt)
      ) {
        throw new BadRequestException('Wait for both reports or the FC Mobile reporting deadline');
      }
      const job = matchRoom.vodAnalysisJobs[0];
      if (!matchRoom.matchEndedAt || !job || !['FAILED', 'COMPLETED'].includes(job.status)) {
        throw new BadRequestException('Wait for the FC Mobile recording review to finish');
      }
      if (![player1Score, player2Score].every(score =>
        score != null && Number.isInteger(score) && score >= 0 && score <= 30)) {
        throw new BadRequestException(
          'Enter both verified scores as whole numbers from 0 to 30',
        );
      }
    }

    const saveDecision = (db: Prisma.TransactionClient) =>
      db.matchReview.update({
        where: { matchRoomId, ...(mobile ? { decision: review.decision } : {}) },
        data: {
          decision,
          reviewerId,
          notes,
          reviewedAt: new Date(),
        },
      });

    let updated;

    if (decision === ReviewDecision.APPROVED) {
      const vodBaseline =
        player1Score == null && player2Score == null
          ? await this.vodAuthoritativeScores.resolveForRoom(matchRoomId)
          : null;
      const p1 = player1Score ?? vodBaseline?.player1Score ?? matchRoom.livePlayer1Score;
      const p2 = player2Score ?? vodBaseline?.player2Score ?? matchRoom.livePlayer2Score;

      updated = await this.prisma.$transaction(async (tx) => {
        const approved = await saveDecision(tx);
        await tx.matchResult.upsert({
          where: { matchId },
          create: {
            matchId,
            player1Score: p1,
            player2Score: p2,
            submittedBy: matchRoom.match.player1Id,
            confirmedBy: reviewerId,
            confirmedBySystem: false,
            status: ResultStatus.CONFIRMED,
            confirmedAt: new Date(),
          },
          update: {
            player1Score: p1,
            player2Score: p2,
            confirmedBy: reviewerId,
            confirmedBySystem: false,
            status: ResultStatus.CONFIRMED,
            confirmedAt: new Date(),
          },
        });

        await tx.matchRoom.update({
          where: { id: matchRoomId },
          data: { status: MatchRoomStatus.COMPLETED },
        });
        await tx.match.update({
          where: { id: matchId },
          data: { status: MatchStatus.COMPLETED },
        });
        return approved;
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

      await this.vodAnalysisQueue.skipVodForResolvedScores(
        matchRoomId,
        'Admin approved — VOD analysis not required',
      );
    } else {
      updated = await saveDecision(this.prisma);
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

  /**
   * Full admin pipeline payload for a match room. When no `MatchReview` row exists, returns a
   * synthetic review wrapper (`id: null`, `decision: null`) so the UI can still render pipeline data.
   */
  async getAdminMatchRoomPipeline(matchRoomId: string) {
    const matchRoom = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      include: ADMIN_PIPELINE_MATCH_ROOM_INCLUDE,
    });
    if (!matchRoom) {
      throw new NotFoundException('Match room not found');
    }

    const review = await this.prisma.matchReview.findUnique({
      where: { matchRoomId },
      include: {
        reviewer: {
          select: { id: true, profile: { select: { displayName: true } } },
        },
      },
    });

    const replayLinks = await this.matchRoomService.getReplayLinksForAdminMatchReview(
      matchRoomId,
      { bypassCache: false, syncTwitchVods: false },
    );

    const enrichedMatchRoom = {
      ...matchRoom,
      ...(matchRoom.match.league?.gameVersion === FC_MOBILE_GAME_VERSION && {
        mobileReview: mobileReviewAdvisory(matchRoom),
      }),
      player1ReplayUrl: replayLinks?.player1ReplayUrl ?? null,
      player2ReplayUrl: replayLinks?.player2ReplayUrl ?? null,
      broadcastReplayUrl: replayLinks?.broadcastReplayUrl ?? null,
    };

    if (review) {
      return {
        ...review,
        matchRoom: enrichedMatchRoom,
      };
    }

    return {
      id: null,
      matchRoomId,
      decision: null,
      reviewerId: null,
      notes: null,
      reviewedAt: null,
      createdAt: matchRoom.createdAt,
      updatedAt: matchRoom.updatedAt,
      autoApproveAt: null,
      additionalProofDeadline: null,
      reviewer: null,
      matchRoom: enrichedMatchRoom,
    };
  }

  async getReviewDetail(matchRoomId: string) {
    const payload = await this.getAdminMatchRoomPipeline(matchRoomId);
    if (!payload.id) {
      throw new NotFoundException('Review not found');
    }
    return payload;
  }

  /**
   * Picks up match rooms where risk scoring / outcome never applied (missed events, transient
   * failures). Runs every 5 minutes so results do not sit indefinitely without a line.
   */
  @Cron(CronSchedule.EVERY_5_MINUTES)
  async processStuckRiskPipeline(): Promise<void> {
    const cutoff = new Date(Date.now() - STUCK_RISK_PIPELINE_GRACE_MS);

    const candidates = await this.prisma.matchRoom.findMany({
      where: {
        matchEndedAt: { not: null, lte: cutoff },
        status: { not: MatchRoomStatus.COMPLETED },
        OR: [
          { riskAssessment: null },
          { riskAssessment: { action: RiskAction.AUTO_APPROVE } },
        ],
        match: {
          OR: [
            { result: null },
            { result: { status: ResultStatus.PENDING } },
          ],
        },
      },
      select: {
        id: true,
        matchId: true,
        proofs: { select: { playerId: true } },
        match: {
          select: {
            player1Id: true,
            player2Id: true,
          },
        },
      },
      take: 50,
      orderBy: { matchEndedAt: 'asc' },
    });

    let processed = 0;
    for (const room of candidates) {
      const { player1Id: p1, player2Id: p2 } = room.match;
      const proofPlayers = new Set(room.proofs.map((p) => p.playerId));
      if (!proofPlayers.has(p1) || !proofPlayers.has(p2)) continue;

      try {
        await this.reassessRisk(room.id);
        processed++;
      } catch (err) {
        this.logger.warn(
          `Stuck risk pipeline: failed room ${room.id} (match ${room.matchId}): ${(err as Error).message}`,
        );
      }
    }

    if (processed > 0) {
      this.logger.log(`Stuck risk pipeline: reassessed ${processed} match room(s)`);
    }
  }

  async reassessRisk(matchRoomId: string): Promise<{
    totalScore: number;
    normalizedScore: number;
    action: string;
    factors: unknown[];
  }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: { id: true, matchId: true },
    });
    if (!room) throw new NotFoundException('Match room not found');

    const result = await this.riskScoringService.assessMatch(matchRoomId, {
      emitAssessmentEvent: false,
    });

    await this.riskAssessmentOutcome.handleOutcome(
      matchRoomId,
      room.matchId,
      result.normalizedScore,
      result.action,
    );

    return {
      totalScore: result.totalScore,
      normalizedScore: result.normalizedScore,
      action: String(result.action),
      factors: result.factors as unknown[],
    };
  }

  async refreshReplayLinksForAdmin(matchRoomId: string): Promise<{
    player1ReplayUrl: string | null;
    player2ReplayUrl: string | null;
    broadcastReplayUrl: string | null;
    steps: string[];
  }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: { id: true },
    });
    if (!room) throw new NotFoundException('Match room not found');

    const replayLinks = await this.matchRoomService.getReplayLinksForAdminMatchReview(
      matchRoomId,
      { bypassCache: true, syncTwitchVods: true },
    );
    if (!replayLinks) throw new NotFoundException('Match room not found');

    return replayLinks;
  }

  /**
   * Re-queue VOD content analysis (admin). Worker picks up within ~30s.
   * Optional `targetPlayerId` limits analysis to that player's Twitch/YouTube stream row(s).
   */
  async enqueueVodReanalysisForAdmin(
    matchRoomId: string,
    body?: { targetPlayerId?: string | null },
  ): Promise<{
    enqueued: boolean;
    message: string;
  }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: {
        id: true,
        mobileStreamEvidence: true,
        match: { select: { player1Id: true, player2Id: true } },
      },
    });
    if (!room) throw new NotFoundException('Match room not found');

    let targetPlayerId: string | null = null;
    const raw = body?.targetPlayerId;
    if (raw != null && String(raw).trim() !== '') {
      const pid = String(raw).trim();
      if (
        pid !== room.match.player1Id &&
        pid !== room.match.player2Id
      ) {
        throw new BadRequestException(
          'targetPlayerId must be this match’s player 1 or player 2',
        );
      }
      if (room.mobileStreamEvidence == null) targetPlayerId = pid;
    }

    const result = await this.vodAnalysisQueue.enqueueForRoom(matchRoomId, {
      force: true,
      targetPlayerId,
    });
    if (!result.ok) {
      return {
        enqueued: false,
        message: result.reason ?? 'Could not enqueue VOD analysis job.',
      };
    }
    const scope =
      targetPlayerId == null
        ? 'all streams'
        : targetPlayerId === room.match.player1Id
          ? 'player 1 stream only'
          : 'player 2 stream only';
    this.logger.log(
      `Admin re-queued VOD analysis for room ${matchRoomId} (${scope})`,
    );
    return {
      enqueued: true,
      message:
        `VOD analysis job set to PENDING (${scope}). The worker runs about every 30 seconds; refresh this dialog to see updated stream summaries.`,
    };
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
            mobileStreamEvidence: true,
            mobileEvidenceMode: true,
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
                result: { select: { status: true } },
              },
            },
          },
        },
      },
    });

    let approved = 0;
    for (const review of expiredReviews) {
      try {
        const { matchRoom } = review;
        if (matchRoom.mobileEvidenceMode === 'LIVE_STREAM' || matchRoom.mobileStreamEvidence != null) continue;
        const matchId = matchRoom.matchId;
        if (await this.vodPipelineGate.shouldDeferMatchFinalization(matchRoom.id)) {
          this.logger.debug(
            `Soft-flag auto-approve skipped: VOD/stream pipeline not settled for room ${matchRoom.id}`,
          );
          continue;
        }
        const isDisputed = matchRoom.match.result?.status === 'DISPUTED';
        const vodScores = await this.vodAuthoritativeScores.resolveForRoom(
          matchRoom.id,
          { disputeContext: isDisputed },
        );
        const mustUseVod =
          await this.vodAuthoritativeScores.requiresAuthoritativeVodScoresForSystemConfirmation(
            matchRoom.id,
          );
        if (mustUseVod && !vodScores) {
          this.logger.warn(
            `Soft-flag auto-approve skipped for ${matchId}: authoritative VOD/OCR score still unavailable — extending review window`,
          );
          await this.prisma.matchReview.update({
            where: { id: review.id },
            data: {
              autoApproveAt: new Date(
                now.getTime() + SOFT_FLAG_AUTO_APPROVE_DELAY_MS,
              ),
            },
          });
          continue;
        }

        const p1 = vodScores?.player1Score ?? matchRoom.livePlayer1Score;
        const p2 = vodScores?.player2Score ?? matchRoom.livePlayer2Score;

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
            confirmedBy: null,
            confirmedBySystem: true,
            status: ResultStatus.CONFIRMED,
            confirmedAt: now,
          },
          update: {
            player1Score: p1,
            player2Score: p2,
            confirmedBy: null,
            confirmedBySystem: true,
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
            undefined,
            true,
          ),
        );

        approved++;
        this.logger.log(
          `SOFT_FLAG auto-approved match ${matchId}: ${p1}-${p2} (review window expired)`,
        );
      } catch (err: unknown) {
        this.logger.error(
          `Failed to auto-approve soft-flagged review ${review.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (approved > 0) {
      this.logger.log(
        `Auto-approved ${approved} soft-flagged review(s)`,
      );
    }
  }

  /**
   * Persist optional per-stream VOD kickoff offset (seconds from VOD t=0). Cleared with `null`.
   * Next VOD analysis run uses this instead of API timestamps and skips on-VOD code scan.
   */
  async updateStreamVodKickoffOffsetForAdmin(
    matchRoomId: string,
    streamId: string,
    vodKickoffOffsetOverrideSec: number | null,
  ): Promise<{ streamId: string; vodKickoffOffsetOverrideSec: number | null }> {
    const stream = await this.prisma.matchStream.findFirst({
      where: { id: streamId, matchRoomId },
      select: { id: true },
    });
    if (!stream) {
      throw new NotFoundException('Stream not found for this room');
    }
    const updated = await this.prisma.matchStream.update({
      where: { id: streamId },
      data: { vodKickoffOffsetOverrideSec },
      select: { id: true, vodKickoffOffsetOverrideSec: true },
    });
    return {
      streamId: updated.id,
      vodKickoffOffsetOverrideSec: updated.vodKickoffOffsetOverrideSec ?? null,
    };
  }
}
