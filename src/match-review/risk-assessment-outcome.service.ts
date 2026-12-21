import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { CrossValidationService } from '../match-proof/cross-validation.service';
import { VodAuthoritativeScoresService } from '../match-proof/vod-authoritative-scores.service';
import { VodPipelineGateService } from '../match-proof/vod-pipeline-gate.service';
import { VodAnalysisQueueService } from '../match-proof/vod-analysis-queue.service';
import { MatchGateway } from '../gateway/match.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { MatchResultConfirmedEvent } from '../common/events';
import {
  RiskAction,
  MatchStatus,
  MatchRoomStatus,
  ResultStatus,
  ReviewDecision,
  NotificationType,
} from '@prisma/client';

/** Same window as SOFT_FLAG review auto-approve; reused when bumping expiry if VOD is still untrusted. */
export const SOFT_FLAG_AUTO_APPROVE_DELAY_MS = 4 * 60 * 60 * 1000;

/** Stored on MatchReview.closedReason when a later AUTO_APPROVE supersedes a pending admin row. */
export const MATCH_REVIEW_CLOSED_SUPERSEDED_AUTO = 'SUPERSEDED_BY_AUTO_APPROVE';

/**
 * Side effects after {@link RiskScoringService.assessMatch} (auto-approve result, review queue, admin
 * notify). Used by {@link ProofPipelineListener} and admin {@link MatchReviewService.reassessRisk}
 * so reassessment applies outcomes in-process (not only via events).
 */
@Injectable()
export class RiskAssessmentOutcomeService {
  private readonly logger = new Logger(RiskAssessmentOutcomeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crossValidationService: CrossValidationService,
    private readonly vodAuthoritativeScores: VodAuthoritativeScoresService,
    private readonly vodPipelineGate: VodPipelineGateService,
    private readonly vodAnalysisQueue: VodAnalysisQueueService,
    private readonly matchGateway: MatchGateway,
    private readonly eventEmitter: EventEmitter2,
    private readonly notificationsService: NotificationsService,
  ) {}

  async handleOutcome(
    matchRoomId: string,
    matchId: string,
    normalizedScore: number,
    action: RiskAction,
  ): Promise<void> {
    // A delayed risk event must never bypass the pilot's human decision gate.
    if (action === RiskAction.AUTO_APPROVE || action === RiskAction.SOFT_FLAG) {
      const room = await this.prisma.matchRoom.findUnique({
        where: { id: matchRoomId },
        select: { mobileEvidenceMode: true, mobileStreamEvidence: true },
      });
      if (room?.mobileEvidenceMode === 'LIVE_STREAM' || room?.mobileStreamEvidence != null)
        action = RiskAction.HARD_FLAG;
    }
    if (action === RiskAction.AUTO_APPROVE) {
      if (await this.vodPipelineGate.shouldDeferMatchFinalization(matchRoomId)) {
        this.logger.log(
          `AUTO_APPROVE deferred: VOD/stream analysis not settled for room ${matchRoomId}`,
        );
        return;
      }
      await this.autoApproveMatch(matchRoomId, matchId);
      return;
    }

    if (action === RiskAction.SOFT_FLAG) {
      const overridden = await this.trySoftFlagOverride(
        matchRoomId,
        matchId,
        normalizedScore,
      );
      if (overridden) return;

      if (await this.shouldDeferSoftFlagForVod(matchRoomId)) {
        this.logger.log(
          `SOFT_FLAG: deferring admin review for room ${matchRoomId} until VOD analysis completes or job is terminal`,
        );
        return;
      }

      const autoApproveAt = new Date(Date.now() + SOFT_FLAG_AUTO_APPROVE_DELAY_MS);
      await this.ensureReviewEntry(matchRoomId, autoApproveAt);
      this.logger.log(
        `Review entry created for SOFT_FLAG room ${matchRoomId} (risk=${normalizedScore}, autoApproveAt=${autoApproveAt.toISOString()})`,
      );
      await this.notifyAdminsOfFlaggedMatch(matchRoomId, matchId, normalizedScore, action);
      return;
    }

    await this.ensureReviewEntry(matchRoomId);
    this.logger.log(
      `Review entry created for room ${matchRoomId} (risk=${normalizedScore}, action=${action})`,
    );
    await this.notifyAdminsOfFlaggedMatch(matchRoomId, matchId, normalizedScore, action);
  }

  /**
   * Ensures an admin review entry exists for a match where VOD analysis completed (or failed)
   * without producing authoritative scores and no confirmed result was found. Notifies admins
   * so the match can be manually reviewed and result confirmed.
   */
  async ensureVodEscalationReview(matchRoomId: string, matchId: string): Promise<void> {
    const before = await this.prisma.matchReview.findUnique({
      where: { matchRoomId },
    });
    await this.ensureReviewEntry(matchRoomId);
    if (before) {
      this.logger.debug(
        `VOD escalation: match review already present for room ${matchRoomId} — skipping duplicate admin notification`,
      );
      return;
    }
    this.logger.warn(
      `VOD escalation: admin review opened for room ${matchRoomId} — VOD analysis produced no authoritative result`,
    );
    await this.notifyAdminsOfFlaggedMatch(matchRoomId, matchId, 0, 'VOD_NO_RESULT');
  }

  /**
   * Avoid opening admin review while VOD is still running: first risk pass often lacks trust factors.
   * After VOD completes, {@link RiskScoringService.assessMatch} runs again and may AUTO_APPROVE or create the review then.
   */
  private async shouldDeferSoftFlagForVod(matchRoomId: string): Promise<boolean> {
    return this.vodPipelineGate.shouldDeferMatchFinalization(matchRoomId);
  }

  private async ensureReviewEntry(matchRoomId: string, autoApproveAt?: Date) {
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

  private async roomHasStrongStreamTrust(matchRoomId: string): Promise<boolean> {
    const streams = await this.prisma.matchStream.findMany({
      where: { matchRoomId },
      select: { contentAnalysisSummary: true },
    });
    for (const s of streams) {
      const j = s.contentAnalysisSummary as Record<string, unknown> | null;
      if (!j) continue;
      if (j.dualStreamAligned === true) return true;
      if (j.verificationCodeFound === true && j.vodScoreMatchesLive === true) {
        return true;
      }
    }
    return false;
  }

  private async trySoftFlagOverride(
    matchRoomId: string,
    matchId: string,
    normalizedScore: number,
  ): Promise<boolean> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: { livePlayer1Score: true, livePlayer2Score: true },
    });
    if (!room) return false;

    const strongTrust = await this.roomHasStrongStreamTrust(matchRoomId);
    const vodScores = await this.vodAuthoritativeScores.resolveForRoom(
      matchRoomId,
    );
    const baselineP1 = vodScores?.player1Score ?? room.livePlayer1Score;
    const baselineP2 = vodScores?.player2Score ?? room.livePlayer2Score;

    const crossResult = await this.crossValidationService.validateCrossPlayer(
      matchRoomId,
      strongTrust ? { ignoreOcrScoreMismatch: true } : undefined,
    );
    const scoreResult = await this.crossValidationService.validateScoreAlignment(
      matchRoomId,
      baselineP1,
      baselineP2,
      strongTrust ? { skipOcr: true } : undefined,
    );

    if (crossResult.isAligned && scoreResult.isAligned) {
      if (await this.vodPipelineGate.shouldDeferMatchFinalization(matchRoomId)) {
        this.logger.debug(
          `SOFT_FLAG override deferred: VOD/stream analysis not settled for room ${matchRoomId}`,
        );
        return false;
      }
      this.logger.log(
        `SOFT_FLAG override for room ${matchRoomId} (risk=${normalizedScore}): cross-validation aligned — auto-approving`,
      );
      const approved = await this.autoApproveMatch(matchRoomId, matchId);
      if (approved) return true;
      const needVod =
        await this.vodAuthoritativeScores.requiresAuthoritativeVodScoresForSystemConfirmation(
          matchRoomId,
        );
      if (needVod) {
        const vsNow = await this.vodAuthoritativeScores.resolveForRoom(
          matchRoomId,
        );
        if (!vsNow) {
          return true;
        }
      }
      return false;
    }

    this.logger.log(
      `SOFT_FLAG for room ${matchRoomId} not overridden: cross=${crossResult.issues.join('; ') || 'ok'}, score=${scoreResult.issues.join('; ') || 'ok'}`,
    );
    return false;
  }

  private async notifyAdminsOfFlaggedMatch(
    matchRoomId: string,
    matchId: string,
    riskScore: number,
    action: string,
  ) {
    try {
      const room = await this.prisma.matchRoom.findUnique({
        where: { id: matchRoomId },
        select: {
          roomCode: true,
          match: {
            select: {
              player1: { select: { profile: { select: { displayName: true } } } },
              player2: { select: { profile: { select: { displayName: true } } } },
            },
          },
        },
      });

      const p1Name = room?.match?.player1?.profile?.displayName ?? 'Player 1';
      const p2Name = room?.match?.player2?.profile?.displayName ?? 'Player 2';
      const roomCode = room?.roomCode ?? matchRoomId;

      const admins = await this.prisma.user.findMany({
        where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
        select: { id: true },
      });

      for (const admin of admins) {
        await this.notificationsService.create({
          userId: admin.id,
          type: NotificationType.MATCH_REVIEW_FLAGGED,
          title: 'Match flagged for review',
          body: `${p1Name} vs ${p2Name} (Room ${roomCode}) — risk score ${riskScore}, action: ${action}`,
          linkUrl: '/admin/match-review',
          metadata: { matchId, matchRoomId, riskScore, action },
        });
      }

      this.logger.log(
        `Notified ${admins.length} admin(s) about flagged match ${matchId}`,
      );
    } catch (err) {
      this.logger.error(
        `Failed to notify admins about flagged match ${matchId}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * @returns true if the match was system-confirmed; false if skipped (e.g. VOD not trustworthy).
   */
  private async autoApproveMatch(
    matchRoomId: string,
    matchId: string,
  ): Promise<boolean> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: {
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
    });

    if (!room) return false;

    const isDisputed = room.match.result?.status === 'DISPUTED';
    const vodScores = await this.vodAuthoritativeScores.resolveForRoom(
      matchRoomId,
      { disputeContext: isDisputed },
    );

    const mustUseVod =
      await this.vodAuthoritativeScores.requiresAuthoritativeVodScoresForSystemConfirmation(
        matchRoomId,
      );
    if (mustUseVod && !vodScores) {
      await this.ensureVodEscalationReview(matchRoomId, matchId);
      this.logger.warn(
        `Auto-approve skipped for match ${matchId} (room ${matchRoomId}): authoritative VOD/OCR score required but not available (failed gates or low confidence) — admin review ensured, fixture stays open`,
      );
      return false;
    }

    const p1Score = vodScores?.player1Score ?? room.livePlayer1Score;
    const p2Score = vodScores?.player2Score ?? room.livePlayer2Score;

    if (vodScores) {
      this.logger.log(
        `Auto-approve ${matchId}: using VOD-derived score ${p1Score}-${p2Score}${isDisputed ? ' [dispute override]' : ''} (live room had ${room.livePlayer1Score}-${room.livePlayer2Score})`,
      );
    }

    await this.prisma.matchResult.upsert({
      where: { matchId },
      create: {
        matchId,
        player1Score: p1Score,
        player2Score: p2Score,
        submittedBy: room.match.player1Id,
        confirmedBy: null,
        confirmedBySystem: true,
        status: ResultStatus.CONFIRMED,
        confirmedAt: new Date(),
      },
      update: {
        player1Score: p1Score,
        player2Score: p2Score,
        confirmedBy: null,
        confirmedBySystem: true,
        status: ResultStatus.CONFIRMED,
        confirmedAt: new Date(),
      },
    });

    await this.closePendingReviewSupersededByAutoApprove(matchRoomId);

    await this.prisma.matchRoom.update({
      where: { id: matchRoomId },
      data: { status: MatchRoomStatus.COMPLETED },
    });

    await this.prisma.match.update({
      where: { id: matchId },
      data: { status: MatchStatus.COMPLETED },
    });

    this.matchGateway.emitToRoom(room.roomCode, 'room:auto-approved', {
      matchId,
      player1Score: p1Score,
      player2Score: p2Score,
    });

    this.matchGateway.broadcastToScoresFeed('scores:result-confirmed', {
      matchId,
      player1Score: p1Score,
      player2Score: p2Score,
    });

    this.eventEmitter.emit(
      'match.result.confirmed',
      new MatchResultConfirmedEvent(
        matchId,
        room.match.leagueId ?? '',
        room.match.seasonId ?? '',
        room.match.player1Id,
        room.match.player2Id,
        p1Score,
        p2Score,
        'SYSTEM',
        false,
        undefined,
        true,
      ),
    );

    await this.vodAnalysisQueue.skipVodForResolvedScores(
      matchRoomId,
      'Auto-approved — VOD pipeline finalized',
    );

    this.logger.log(`Match ${matchId} auto-approved: ${p1Score}-${p2Score}`);
    return true;
  }

  private async closePendingReviewSupersededByAutoApprove(
    matchRoomId: string,
  ): Promise<void> {
    const result = await this.prisma.matchReview.updateMany({
      where: {
        matchRoomId,
        decision: ReviewDecision.PENDING,
      },
      data: {
        decision: ReviewDecision.APPROVED,
        reviewerId: null,
        reviewedAt: new Date(),
        closedReason: MATCH_REVIEW_CLOSED_SUPERSEDED_AUTO,
        notes:
          'Closed automatically: a later risk assessment auto-approved this match (e.g. after VOD analysis).',
        autoApproveAt: null,
      },
    });

    if (result.count > 0) {
      this.logger.log(
        `Closed ${result.count} pending match review(s) for room ${matchRoomId} (${MATCH_REVIEW_CLOSED_SUPERSEDED_AUTO})`,
      );
    }
  }
}
