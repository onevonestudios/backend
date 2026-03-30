import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { RiskAction } from '@prisma/client';

interface ThresholdConfig {
  autoApproveMax: number;
  softFlagMax: number;
  hardFlagMax: number;
  factorWeights: Record<string, number>;
}

const DEFAULT_THRESHOLD: ThresholdConfig = {
  autoApproveMax: 30,
  softFlagMax: 50,
  hardFlagMax: 70,
  factorWeights: {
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
  },
};

@Injectable()
export class RiskThresholdService {
  private readonly logger = new Logger(RiskThresholdService.name);

  constructor(private readonly prisma: PrismaService) {}

  async getActiveConfig(): Promise<ThresholdConfig> {
    const active = await this.prisma.riskThresholdConfig.findFirst({
      where: { isActive: true },
      orderBy: { version: 'desc' },
    });

    if (!active) return DEFAULT_THRESHOLD;

    return {
      autoApproveMax: active.autoApproveMax,
      softFlagMax: active.softFlagMax,
      hardFlagMax: active.hardFlagMax,
      factorWeights: active.factorWeights as Record<string, number>,
    };
  }

  resolveAction(normalizedScore: number, config: ThresholdConfig): RiskAction {
    if (normalizedScore <= config.autoApproveMax) return RiskAction.AUTO_APPROVE;
    if (normalizedScore <= config.softFlagMax) return RiskAction.SOFT_FLAG;
    if (normalizedScore <= config.hardFlagMax) return RiskAction.HARD_FLAG;
    return RiskAction.BLOCK;
  }

  async createConfig(data: {
    autoApproveMax: number;
    softFlagMax: number;
    hardFlagMax: number;
    factorWeights: Record<string, number>;
  }) {
    const latestVersion = await this.prisma.riskThresholdConfig.findFirst({
      orderBy: { version: 'desc' },
      select: { version: true },
    });

    const newVersion = (latestVersion?.version ?? 0) + 1;

    return this.prisma.riskThresholdConfig.create({
      data: {
        version: newVersion,
        isActive: false,
        ...data,
      },
    });
  }

  async activateConfig(version: number) {
    await this.prisma.$transaction([
      this.prisma.riskThresholdConfig.updateMany({
        where: { isActive: true },
        data: { isActive: false },
      }),
      this.prisma.riskThresholdConfig.update({
        where: { version },
        data: { isActive: true },
      }),
    ]);

    this.logger.log(`Activated risk threshold config version ${version}`);
  }

  async getConfigHistory() {
    return this.prisma.riskThresholdConfig.findMany({
      orderBy: { version: 'desc' },
    });
  }

  async getOutcomeStats(version: number) {
    const config = await this.prisma.riskThresholdConfig.findUnique({
      where: { version },
    });
    if (!config) return null;

    const assessments = await this.prisma.matchRiskAssessment.findMany({
      where: { assessedAt: { gte: config.createdAt } },
      include: {
        matchRoom: {
          include: {
            review: { select: { decision: true } },
          },
        },
      },
    });

    let totalAssessed = 0;
    let autoApproved = 0;
    let flaggedAndApproved = 0;
    let flaggedAndRejected = 0;

    for (const a of assessments) {
      totalAssessed++;
      if (a.action === RiskAction.AUTO_APPROVE) autoApproved++;
      if (a.matchRoom.review?.decision === 'APPROVED' && a.action !== RiskAction.AUTO_APPROVE) {
        flaggedAndApproved++;
      }
      if (a.matchRoom.review?.decision === 'REJECTED') {
        flaggedAndRejected++;
      }
    }

    const falsePositiveRate =
      flaggedAndApproved + flaggedAndRejected > 0
        ? flaggedAndApproved / (flaggedAndApproved + flaggedAndRejected)
        : 0;

    return {
      version,
      totalAssessed,
      autoApproved,
      flaggedAndApproved,
      flaggedAndRejected,
      falsePositiveRate: Math.round(falsePositiveRate * 100) / 100,
      autoApproveRate:
        totalAssessed > 0
          ? Math.round((autoApproved / totalAssessed) * 100) / 100
          : 0,
    };
  }
}
