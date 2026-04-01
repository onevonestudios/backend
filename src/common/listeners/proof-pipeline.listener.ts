import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../../database/prisma.service';
import { RiskScoringService } from '../../risk-scoring/risk-scoring.service';
import { MatchReviewService } from '../../match-review/match-review.service';
import { CrossValidationService } from '../../match-proof/cross-validation.service';
import { MatchGateway } from '../../gateway/match.gateway';
import { NotificationsService } from '../../notifications/notifications.service';
import {
  MatchProofSubmittedEvent,
  MatchRiskAssessedEvent,
  MatchResultConfirmedEvent,
} from '../events';
import {
  RiskAction,
  MatchStatus,
  MatchRoomStatus,
  ResultStatus,
  NotificationType,
} from '@prisma/client';

const SOFT_FLAG_AUTO_APPROVE_DELAY_MS = 4 * 60 * 60 * 1000;

@Injectable()
export class ProofPipelineListener {
  private readonly logger = new Logger(ProofPipelineListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly riskScoringService: RiskScoringService,
    private readonly matchReviewService: MatchReviewService,
    private readonly crossValidationService: CrossValidationService,
    private readonly matchGateway: MatchGateway,
    private readonly eventEmitter: EventEmitter2,
    private readonly notificationsService: NotificationsService,
  ) {}

  @OnEvent('match.proof.submitted')
  async handleProofSubmitted(event: MatchProofSubmittedEvent) {
    const { matchRoomId } = event;

    try {
      const proofs = await this.prisma.matchProof.findMany({
        where: { matchRoomId },
        select: { playerId: true },
      });

      const room = await this.prisma.matchRoom.findUnique({
        where: { id: matchRoomId },
        select: {
          match: { select: { player1Id: true, player2Id: true } },
        },
      });

      if (!room) return;

      const playerIds = new Set(proofs.map((p) => p.playerId));
      const bothSubmitted =
        playerIds.has(room.match.player1Id) &&
        playerIds.has(room.match.player2Id);

      if (!bothSubmitted) {
        this.logger.debug(
          `Room ${matchRoomId}: waiting for other player's proof`,
        );
        return;
      }

      this.logger.log(
        `Room ${matchRoomId}: both players submitted proof — triggering risk assessment`,
      );

      await this.riskScoringService.assessMatch(matchRoomId);
    } catch (err) {
      this.logger.error(
        `Failed to process proof submission for room ${matchRoomId}: ${(err as Error).message}`,
      );
    }
  }

  @OnEvent('match.risk.assessed')
  async handleRiskAssessed(event: MatchRiskAssessedEvent) {
    const { matchRoomId, matchId, normalizedScore, action } = event;

    try {
      if (action === RiskAction.AUTO_APPROVE) {
        await this.autoApproveMatch(matchRoomId, matchId);
        return;
      }

      if (action === RiskAction.SOFT_FLAG) {
        const overridden = await this.trySoftFlagOverride(matchRoomId, matchId, normalizedScore);
        if (overridden) return;

        const autoApproveAt = new Date(Date.now() + SOFT_FLAG_AUTO_APPROVE_DELAY_MS);
        await this.matchReviewService.createReviewEntry(matchRoomId, autoApproveAt);
        this.logger.log(
          `Review entry created for SOFT_FLAG room ${matchRoomId} (risk=${normalizedScore}, autoApproveAt=${autoApproveAt.toISOString()})`,
        );
        await this.notifyAdminsOfFlaggedMatch(matchRoomId, matchId, normalizedScore, action);
        return;
      }

      await this.matchReviewService.createReviewEntry(matchRoomId);
      this.logger.log(
        `Review entry created for room ${matchRoomId} (risk=${normalizedScore}, action=${action})`,
      );
      await this.notifyAdminsOfFlaggedMatch(matchRoomId, matchId, normalizedScore, action);
    } catch (err) {
      this.logger.error(
        `Failed to handle risk assessment for room ${matchRoomId}: ${(err as Error).message}`,
      );
    }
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

    const crossResult = await this.crossValidationService.validateCrossPlayer(matchRoomId);
    const scoreResult = await this.crossValidationService.validateScoreAlignment(
      matchRoomId,
      room.livePlayer1Score,
      room.livePlayer2Score,
    );

    if (crossResult.isAligned && scoreResult.isAligned) {
      this.logger.log(
        `SOFT_FLAG override for room ${matchRoomId} (risk=${normalizedScore}): cross-validation aligned — auto-approving`,
      );
      await this.autoApproveMatch(matchRoomId, matchId);
      return true;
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

  private async autoApproveMatch(
    matchRoomId: string,
    matchId: string,
  ) {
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
          },
        },
      },
    });

    if (!room) return;

    const p1Score = room.livePlayer1Score;
    const p2Score = room.livePlayer2Score;

    await this.prisma.matchResult.upsert({
      where: { matchId },
      create: {
        matchId,
        player1Score: p1Score,
        player2Score: p2Score,
        submittedBy: room.match.player1Id,
        confirmedBy: 'SYSTEM',
        status: ResultStatus.CONFIRMED,
        confirmedAt: new Date(),
      },
      update: {
        player1Score: p1Score,
        player2Score: p2Score,
        confirmedBy: 'SYSTEM',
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
      ),
    );

    this.logger.log(
      `Match ${matchId} auto-approved: ${p1Score}-${p2Score}`,
    );
  }
}
