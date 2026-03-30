import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { RiskAction, ReviewDecision } from '@prisma/client';

export interface AntiCheatMetrics {
  overview: {
    totalMatchRooms: number;
    totalProofsSubmitted: number;
    totalRiskAssessments: number;
    totalReviews: number;
  };
  riskDistribution: {
    autoApproved: number;
    softFlagged: number;
    hardFlagged: number;
    blocked: number;
  };
  reviewOutcomes: {
    pending: number;
    approved: number;
    rejected: number;
    escalated: number;
    infoRequested: number;
  };
  rates: {
    autoApproveRate: number;
    falsePositiveRate: number;
    fraudDetectionRate: number;
    averageRiskScore: number;
  };
  proofTypeAdoption: {
    screenshot: number;
    video: number;
    stream: number;
  };
}

@Injectable()
export class RiskMetricsService {
  constructor(private readonly prisma: PrismaService) {}

  async getMetrics(windowDays = 30): Promise<AntiCheatMetrics> {
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

    const [
      totalMatchRooms,
      totalProofs,
      totalAssessments,
      totalReviews,
      riskCounts,
      reviewCounts,
      proofTypes,
      avgScore,
    ] = await Promise.all([
      this.prisma.matchRoom.count({ where: { createdAt: { gte: since } } }),
      this.prisma.matchProof.count({ where: { createdAt: { gte: since } } }),
      this.prisma.matchRiskAssessment.count({ where: { assessedAt: { gte: since } } }),
      this.prisma.matchReview.count({ where: { createdAt: { gte: since } } }),

      Promise.all([
        this.prisma.matchRiskAssessment.count({
          where: { action: RiskAction.AUTO_APPROVE, assessedAt: { gte: since } },
        }),
        this.prisma.matchRiskAssessment.count({
          where: { action: RiskAction.SOFT_FLAG, assessedAt: { gte: since } },
        }),
        this.prisma.matchRiskAssessment.count({
          where: { action: RiskAction.HARD_FLAG, assessedAt: { gte: since } },
        }),
        this.prisma.matchRiskAssessment.count({
          where: { action: RiskAction.BLOCK, assessedAt: { gte: since } },
        }),
      ]),

      Promise.all([
        this.prisma.matchReview.count({
          where: { decision: ReviewDecision.PENDING, createdAt: { gte: since } },
        }),
        this.prisma.matchReview.count({
          where: { decision: ReviewDecision.APPROVED, createdAt: { gte: since } },
        }),
        this.prisma.matchReview.count({
          where: { decision: ReviewDecision.REJECTED, createdAt: { gte: since } },
        }),
        this.prisma.matchReview.count({
          where: { decision: ReviewDecision.ESCALATED, createdAt: { gte: since } },
        }),
        this.prisma.matchReview.count({
          where: { decision: ReviewDecision.INFO_REQUESTED, createdAt: { gte: since } },
        }),
      ]),

      Promise.all([
        this.prisma.matchProof.count({
          where: { proofType: 'SCREENSHOT', createdAt: { gte: since } },
        }),
        this.prisma.matchProof.count({
          where: { proofType: 'VIDEO', createdAt: { gte: since } },
        }),
        this.prisma.matchProof.count({
          where: { proofType: 'STREAM', createdAt: { gte: since } },
        }),
      ]),

      this.prisma.matchRiskAssessment.aggregate({
        _avg: { normalizedScore: true },
        where: { assessedAt: { gte: since } },
      }),
    ]);

    const [autoApproved, softFlagged, hardFlagged, blocked] = riskCounts;
    const [pending, approved, rejected, escalated, infoRequested] = reviewCounts;
    const [screenshot, video, stream] = proofTypes;

    const flaggedTotal = softFlagged + hardFlagged + blocked;
    const flaggedReviewed = approved + rejected;
    const falsePositiveRate =
      flaggedReviewed > 0 ? approved / flaggedReviewed : 0;
    const fraudDetectionRate =
      totalAssessments > 0 ? rejected / totalAssessments : 0;

    return {
      overview: {
        totalMatchRooms,
        totalProofsSubmitted: totalProofs,
        totalRiskAssessments: totalAssessments,
        totalReviews,
      },
      riskDistribution: {
        autoApproved,
        softFlagged,
        hardFlagged,
        blocked,
      },
      reviewOutcomes: {
        pending,
        approved,
        rejected,
        escalated,
        infoRequested,
      },
      rates: {
        autoApproveRate:
          totalAssessments > 0
            ? Math.round((autoApproved / totalAssessments) * 100) / 100
            : 0,
        falsePositiveRate: Math.round(falsePositiveRate * 100) / 100,
        fraudDetectionRate: Math.round(fraudDetectionRate * 100) / 100,
        averageRiskScore: Math.round(avgScore._avg.normalizedScore ?? 0),
      },
      proofTypeAdoption: {
        screenshot,
        video,
        stream,
      },
    };
  }
}
