import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { RiskAction, ProofType, ProofValidationStatus, SkillTier } from '@prisma/client';
import { MatchRiskAssessedEvent } from '../common/events';

interface RiskFactor {
  type: string;
  points: number;
  details: string;
  triggeredAt: Date;
}

const DEFAULT_WEIGHTS = {
  DURATION_TOO_SHORT: 30,
  DURATION_TOO_LONG: 15,
  PROOF_QUALITY_INSUFFICIENT: 25,
  STREAM_INVALID: 40,
  OPPONENT_PATTERN: 20,
  SUBMISSION_DELAY: 15,
  HISTORICAL_FLAGS: 25,
  NEW_ACCOUNT: 10,
  DUPLICATE_MEDIA: 50,
  METADATA_MISMATCH: 35,
};

@Injectable()
export class RiskScoringService {
  private readonly logger = new Logger(RiskScoringService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async assessMatch(matchRoomId: string): Promise<{
    totalScore: number;
    normalizedScore: number;
    action: RiskAction;
    factors: RiskFactor[];
  }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      include: {
        match: {
          include: {
            player1: { select: { id: true, skillTier: true, createdAt: true } },
            player2: { select: { id: true, skillTier: true, createdAt: true } },
          },
        },
        proofs: true,
        streams: true,
      },
    });

    if (!room) throw new Error('Match room not found');

    const factors: RiskFactor[] = [];
    const now = new Date();

    if (room.matchStartedAt && room.matchEndedAt) {
      const durationMs = room.matchEndedAt.getTime() - room.matchStartedAt.getTime();
      const durationMin = durationMs / 60000;

      if (durationMin < 3) {
        factors.push({
          type: 'DURATION_TOO_SHORT',
          points: DEFAULT_WEIGHTS.DURATION_TOO_SHORT,
          details: `Match lasted ${durationMin.toFixed(1)} minutes (minimum: 3)`,
          triggeredAt: now,
        });
      }

      if (durationMin > 60) {
        factors.push({
          type: 'DURATION_TOO_LONG',
          points: DEFAULT_WEIGHTS.DURATION_TOO_LONG,
          details: `Match lasted ${durationMin.toFixed(1)} minutes (unusual length)`,
          triggeredAt: now,
        });
      }
    }

    const eliteTiers: SkillTier[] = [SkillTier.ELITE];
    const highTiers: SkillTier[] = [SkillTier.ELITE, SkillTier.ADVANCED];

    for (const proof of room.proofs) {
      const player =
        proof.playerId === room.match.player1Id
          ? room.match.player1
          : room.match.player2;

      if (
        eliteTiers.includes(player.skillTier) &&
        proof.proofType === ProofType.SCREENSHOT
      ) {
        factors.push({
          type: 'PROOF_QUALITY_INSUFFICIENT',
          points: DEFAULT_WEIGHTS.PROOF_QUALITY_INSUFFICIENT,
          details: `Elite player submitted screenshot only`,
          triggeredAt: now,
        });
      }
    }

    for (const stream of room.streams) {
      if (stream.validationStatus === ProofValidationStatus.INVALID) {
        factors.push({
          type: 'STREAM_INVALID',
          points: DEFAULT_WEIGHTS.STREAM_INVALID,
          details: `Stream validation failed: ${stream.validationError || 'unknown'}`,
          triggeredAt: now,
        });
      }
    }

    const player1Id = room.match.player1Id;
    const player2Id = room.match.player2Id;
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const recentMatchCount = await this.prisma.match.count({
      where: {
        OR: [
          { player1Id, player2Id },
          { player1Id: player2Id, player2Id: player1Id },
        ],
        scheduledDate: { gte: oneDayAgo },
      },
    });

    if (recentMatchCount > 3) {
      factors.push({
        type: 'OPPONENT_PATTERN',
        points: DEFAULT_WEIGHTS.OPPONENT_PATTERN,
        details: `Same opponent ${recentMatchCount}x in last 24 hours`,
        triggeredAt: now,
      });
    }

    for (const proof of room.proofs) {
      if (
        room.matchEndedAt &&
        proof.submittedAt.getTime() - room.matchEndedAt.getTime() > 10 * 60 * 1000
      ) {
        factors.push({
          type: 'SUBMISSION_DELAY',
          points: DEFAULT_WEIGHTS.SUBMISSION_DELAY,
          details: `Proof submitted ${Math.round((proof.submittedAt.getTime() - room.matchEndedAt.getTime()) / 60000)} min after match end`,
          triggeredAt: now,
        });
      }
    }

    for (const player of [room.match.player1, room.match.player2]) {
      const priorFlags = await this.prisma.matchReview.count({
        where: {
          matchRoom: {
            match: {
              OR: [
                { player1Id: player.id },
                { player2Id: player.id },
              ],
            },
          },
          decision: { in: ['REJECTED', 'ESCALATED'] },
        },
      });

      if (priorFlags >= 2) {
        factors.push({
          type: 'HISTORICAL_FLAGS',
          points: DEFAULT_WEIGHTS.HISTORICAL_FLAGS,
          details: `Player ${player.id} has ${priorFlags} prior flags`,
          triggeredAt: now,
        });
      }

      const accountAgeDays = (now.getTime() - player.createdAt.getTime()) / (24 * 60 * 60 * 1000);
      if (accountAgeDays < 7) {
        factors.push({
          type: 'NEW_ACCOUNT',
          points: DEFAULT_WEIGHTS.NEW_ACCOUNT,
          details: `Account is ${Math.floor(accountAgeDays)} days old`,
          triggeredAt: now,
        });
      }
    }

    for (const proof of room.proofs) {
      if (!proof.fileHash) continue;
      const duplicate = await this.prisma.matchProof.findFirst({
        where: {
          fileHash: proof.fileHash,
          id: { not: proof.id },
        },
      });
      if (duplicate) {
        factors.push({
          type: 'DUPLICATE_MEDIA',
          points: DEFAULT_WEIGHTS.DUPLICATE_MEDIA,
          details: `File hash matches existing proof ${duplicate.id}`,
          triggeredAt: now,
        });
      }
    }

    const totalScore = factors.reduce((sum, f) => sum + f.points, 0);
    const maxPossible = Object.values(DEFAULT_WEIGHTS).reduce((a, b) => a + b, 0);
    const normalizedScore = Math.min(100, Math.round((totalScore / maxPossible) * 100));

    let action: RiskAction;
    if (normalizedScore <= 30) action = RiskAction.AUTO_APPROVE;
    else if (normalizedScore <= 50) action = RiskAction.SOFT_FLAG;
    else if (normalizedScore <= 70) action = RiskAction.HARD_FLAG;
    else action = RiskAction.BLOCK;

    await this.prisma.matchRiskAssessment.upsert({
      where: { matchRoomId },
      create: {
        matchRoomId,
        totalScore,
        normalizedScore,
        factors: JSON.parse(JSON.stringify(factors)),
        action,
      },
      update: {
        totalScore,
        normalizedScore,
        factors: JSON.parse(JSON.stringify(factors)),
        action,
        assessedAt: now,
      },
    });

    this.eventEmitter.emit(
      'match.risk.assessed',
      new MatchRiskAssessedEvent(matchRoomId, room.matchId, normalizedScore, action),
    );

    this.logger.log(
      `Risk assessment for room ${matchRoomId}: score=${normalizedScore}, action=${action}`,
    );

    return { totalScore, normalizedScore, action, factors };
  }
}
