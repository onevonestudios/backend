import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';

interface ReputationChange {
  event: string;
  scoreDelta: number;
}

const REPUTATION_EVENTS: Record<string, number> = {
  MATCH_VERIFIED_AUTO: 2,
  MATCH_VERIFIED_STREAM: 3,
  FLAGGED_BUT_CLEARED: 5,
  FRAUD_CONFIRMED: -50,
  SUCCESSFUL_APPEAL: 10,
  BAD_FAITH_DISPUTE: -25,
};

const MIN_REPUTATION = 0;
const MAX_REPUTATION = 1000;
const DEFAULT_REPUTATION = 500;

@Injectable()
export class ReputationService {
  private readonly logger = new Logger(ReputationService.name);

  constructor(private readonly prisma: PrismaService) {}

  async getOrCreateReputation(userId: string) {
    let rep = await this.prisma.playerReputation.findUnique({
      where: { userId },
    });

    if (!rep) {
      rep = await this.prisma.playerReputation.create({
        data: {
          userId,
          reputationScore: DEFAULT_REPUTATION,
        },
      });
    }

    return rep;
  }

  async updateReputation(
    userId: string,
    event: string,
    matchId?: string,
  ): Promise<ReputationChange> {
    const delta = REPUTATION_EVENTS[event];
    if (delta === undefined) {
      this.logger.warn(`Unknown reputation event: ${event}`);
      return { event, scoreDelta: 0 };
    }

    const rep = await this.getOrCreateReputation(userId);
    const scoreBefore = rep.reputationScore;
    const newScore = Math.max(
      MIN_REPUTATION,
      Math.min(MAX_REPUTATION, scoreBefore + delta),
    );

    const counters: Record<string, number> = {};
    if (delta > 0) {
      counters.verifiedMatchesCount = { increment: 1 } as unknown as number;
    }
    if (event === 'FRAUD_CONFIRMED') {
      counters.fraudConfirmedCount = { increment: 1 } as unknown as number;
    }
    if (event.includes('FLAGGED')) {
      counters.flaggedMatchesCount = { increment: 1 } as unknown as number;
    }

    await this.prisma.$transaction([
      this.prisma.playerReputation.update({
        where: { userId },
        data: {
          reputationScore: newScore,
          lastUpdatedAt: new Date(),
          ...(delta > 0 ? { verifiedMatchesCount: { increment: 1 } } : {}),
          ...(event === 'FRAUD_CONFIRMED'
            ? { fraudConfirmedCount: { increment: 1 } }
            : {}),
          ...(event.includes('FLAGGED')
            ? { flaggedMatchesCount: { increment: 1 } }
            : {}),
        },
      }),
      this.prisma.reputationHistory.create({
        data: {
          reputationId: rep.id,
          event,
          scoreDelta: delta,
          scoreBefore,
          scoreAfter: newScore,
          matchId,
        },
      }),
    ]);

    this.logger.log(
      `Reputation updated for ${userId}: ${scoreBefore} → ${newScore} (${event}: ${delta > 0 ? '+' : ''}${delta})`,
    );

    return { event, scoreDelta: delta };
  }

  async getReputationHistory(userId: string, limit = 20) {
    const rep = await this.prisma.playerReputation.findUnique({
      where: { userId },
      include: {
        history: {
          orderBy: { createdAt: 'desc' },
          take: limit,
        },
      },
    });
    return rep;
  }

  getReputationTier(score: number): {
    tier: string;
    benefits: string;
    proofReduction: boolean;
    challengeExempt: boolean;
    mandatoryReview: boolean;
  } {
    if (score >= 800) {
      return {
        tier: 'TRUSTED',
        benefits: 'Reduced proof requirements, exempt from random challenges, priority queue',
        proofReduction: true,
        challengeExempt: true,
        mandatoryReview: false,
      };
    }
    if (score >= 600) {
      return {
        tier: 'STANDARD',
        benefits: 'Standard treatment',
        proofReduction: false,
        challengeExempt: false,
        mandatoryReview: false,
      };
    }
    if (score >= 400) {
      return {
        tier: 'WATCHED',
        benefits: 'Increased scrutiny on matches',
        proofReduction: false,
        challengeExempt: false,
        mandatoryReview: false,
      };
    }
    return {
      tier: 'RESTRICTED',
      benefits: 'Mandatory video/stream proof, all matches reviewed',
      proofReduction: false,
      challengeExempt: false,
      mandatoryReview: true,
    };
  }

  @OnEvent('match.result.confirmed')
  async handleMatchConfirmed(payload: { matchId: string; player1Id?: string; player2Id?: string }) {
    if (!payload.player1Id || !payload.player2Id) return;
    const event = 'MATCH_VERIFIED_AUTO';
    await this.updateReputation(payload.player1Id, event, payload.matchId);
    await this.updateReputation(payload.player2Id, event, payload.matchId);
  }

  @OnEvent('match.review.decision')
  async handleReviewDecision(payload: {
    matchRoomId: string;
    matchId: string;
    decision: string;
    reviewerId: string;
  }) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: payload.matchRoomId },
      include: {
        match: { select: { player1Id: true, player2Id: true } },
      },
    });

    if (!room) return;

    if (payload.decision === 'APPROVED') {
      await this.updateReputation(
        room.match.player1Id,
        'FLAGGED_BUT_CLEARED',
        payload.matchId,
      );
      await this.updateReputation(
        room.match.player2Id,
        'FLAGGED_BUT_CLEARED',
        payload.matchId,
      );
    }

    if (payload.decision === 'REJECTED') {
      await this.updateReputation(
        room.match.player1Id,
        'FRAUD_CONFIRMED',
        payload.matchId,
      );
      await this.updateReputation(
        room.match.player2Id,
        'FRAUD_CONFIRMED',
        payload.matchId,
      );
    }
  }
}
