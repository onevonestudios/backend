import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { RiskAction } from '@prisma/client';

export interface ThresholdConfig {
  autoApproveMax: number;
  softFlagMax: number;
  hardFlagMax: number;
  factorWeights: Record<string, number>;
  autoConfirmDelayMs: number;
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
    STREAM_TITLE_MISMATCH: 40,
    SCORE_MONOTONICITY_VIOLATED: 80,
    STREAM_CONTENT_MISMATCH: 35,
    DUAL_STREAM_DIVERGENT: 75,
    OVERHEAD_ID_MISMATCH: 100,
    STREAM_VERIFICATION_MISSING: 30,
    SIDE_UNSET: 12,
    KIT_COLOR_CONFLICTS_DECLARED_SIDES: 18,
  },
  autoConfirmDelayMs: 86400000,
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
      autoConfirmDelayMs: Number(active.autoConfirmDelayMs),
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
    autoConfirmDelayMs?: number;
  }) {
    const latestVersion = await this.prisma.riskThresholdConfig.findFirst({
      orderBy: { version: 'desc' },
      select: { version: true },
    });

    const newVersion = (latestVersion?.version ?? 0) + 1;
    const { autoConfirmDelayMs: delayMs, ...rest } = data;

    return this.prisma.riskThresholdConfig.create({
      data: {
        version: newVersion,
        isActive: false,
        ...rest,
        autoConfirmDelayMs: BigInt(delayMs ?? DEFAULT_THRESHOLD.autoConfirmDelayMs),
      },
    });
  }

  /** JSON-safe active row for admin UI; falls back to code defaults when no DB row exists. */
  async getActiveConfigForAdmin(): Promise<{
    id: string | null;
    version: number;
    isActive: boolean;
    autoApproveMax: number;
    softFlagMax: number;
    hardFlagMax: number;
    factorWeights: Record<string, number>;
    autoConfirmDelayMs: number;
    createdAt: string | null;
    updatedAt: string | null;
  }> {
    const row = await this.prisma.riskThresholdConfig.findFirst({
      where: { isActive: true },
      orderBy: { version: 'desc' },
    });

    if (!row) {
      const c = DEFAULT_THRESHOLD;
      return {
        id: null,
        version: 0,
        isActive: false,
        autoApproveMax: c.autoApproveMax,
        softFlagMax: c.softFlagMax,
        hardFlagMax: c.hardFlagMax,
        factorWeights: { ...c.factorWeights },
        autoConfirmDelayMs: c.autoConfirmDelayMs,
        createdAt: null,
        updatedAt: null,
      };
    }

    return {
      id: row.id,
      version: row.version,
      isActive: row.isActive,
      autoApproveMax: row.autoApproveMax,
      softFlagMax: row.softFlagMax,
      hardFlagMax: row.hardFlagMax,
      factorWeights: row.factorWeights as Record<string, number>,
      autoConfirmDelayMs: Number(row.autoConfirmDelayMs),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /**
   * Creates a new config version, activates it, and deactivates all others (audit trail preserved).
   */
  async replaceActiveConfig(input: {
    autoApproveMax: number;
    softFlagMax: number;
    hardFlagMax: number;
    factorWeights: Record<string, number>;
    autoConfirmDelayMs: number;
  }) {
    const requiredKeys = Object.keys(DEFAULT_THRESHOLD.factorWeights);
    for (const key of requiredKeys) {
      if (typeof input.factorWeights[key] !== 'number' || !Number.isFinite(input.factorWeights[key])) {
        throw new BadRequestException(`Missing or invalid factor weight: ${key}`);
      }
    }

    const latest = await this.prisma.riskThresholdConfig.findFirst({
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const newVersion = (latest?.version ?? 0) + 1;

    const created = await this.prisma.$transaction(async (tx) => {
      await tx.riskThresholdConfig.updateMany({
        where: { isActive: true },
        data: { isActive: false },
      });

      return tx.riskThresholdConfig.create({
        data: {
          version: newVersion,
          isActive: true,
          autoApproveMax: input.autoApproveMax,
          softFlagMax: input.softFlagMax,
          hardFlagMax: input.hardFlagMax,
          factorWeights: input.factorWeights,
          autoConfirmDelayMs: BigInt(input.autoConfirmDelayMs),
        },
      });
    });

    this.logger.log(`Risk threshold config v${created.version} activated`);

    return this.getActiveConfigForAdmin();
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
