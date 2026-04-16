import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../database/prisma.service';
import { RiskScoringService } from '../../risk-scoring/risk-scoring.service';
import { RiskAssessmentOutcomeService } from '../../match-review/risk-assessment-outcome.service';
import { RiskAction, ScoreAgreementStatus } from '@prisma/client';
import { MatchProofSubmittedEvent, MatchRiskAssessedEvent } from '../events';
import { VodAnalysisQueueService } from '../../match-proof/vod-analysis-queue.service';

@Injectable()
export class ProofPipelineListener {
  private readonly logger = new Logger(ProofPipelineListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly riskScoringService: RiskScoringService,
    private readonly riskAssessmentOutcome: RiskAssessmentOutcomeService,
    private readonly vodAnalysisQueue: VodAnalysisQueueService,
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
          scoreAgreementStatus: true,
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

      if (room.scoreAgreementStatus === ScoreAgreementStatus.DISPUTED) {
        const enq = await this.vodAnalysisQueue.enqueueForRoom(matchRoomId);
        if (enq.ok) {
          this.logger.log(
            `Room ${matchRoomId}: score dispute + both proofs — VOD analysis enqueued`,
          );
        } else if (enq.reason) {
          this.logger.debug(
            `Room ${matchRoomId}: VOD enqueue skipped after dispute proofs: ${enq.reason}`,
          );
        }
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
      await this.riskAssessmentOutcome.handleOutcome(
        matchRoomId,
        matchId,
        normalizedScore,
        action as RiskAction,
      );
    } catch (err) {
      this.logger.error(
        `Failed to handle risk assessment for room ${matchRoomId}: ${(err as Error).message}`,
      );
    }
  }
}
