import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ChampionsLeagueMatchStatus, RankThreshold, SkillTier } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';

type ThresholdInput = Pick<RankThreshold, 'tier' | 'minPoints' | 'maxPoints'>;
type UserRankSnapshot = {
  skillTier: SkillTier;
  rankPointsTotal: number;
  rankPointsCompetitive: number;
  rankPointsAdjustment: number;
};

const TIER_ORDER: Record<SkillTier, number> = {
  BEGINNER: 0,
  INTERMEDIATE: 1,
  ADVANCED: 2,
  ELITE: 3,
  CHAMPIONS: 4,
};

const ORDERED_TIERS: SkillTier[] = [
  SkillTier.BEGINNER,
  SkillTier.INTERMEDIATE,
  SkillTier.ADVANCED,
  SkillTier.ELITE,
];

@Injectable()
export class RankingService {
  constructor(private readonly prisma: PrismaService) {}

  async getThresholds() {
    const thresholds = await this.prisma.rankThreshold.findMany({
      orderBy: { minPoints: 'asc' },
    });

    this.validateThresholds(thresholds);

    return thresholds;
  }

  async updateThresholds(thresholds: ThresholdInput[]) {
    const normalizedThresholds = this.validateThresholds(thresholds);

    await this.prisma.$transaction(async (tx) => {
      for (const threshold of normalizedThresholds) {
        await tx.rankThreshold.upsert({
          where: { tier: threshold.tier },
          update: {
            minPoints: threshold.minPoints,
            maxPoints: threshold.maxPoints,
          },
          create: {
            tier: threshold.tier,
            minPoints: threshold.minPoints,
            maxPoints: threshold.maxPoints,
          },
        });
      }
    });

    await this.promoteUsersAfterThresholdUpdate(normalizedThresholds);

    return this.getThresholds();
  }

  async getUserSkillTier(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { skillTier: true },
    });

    return user?.skillTier ?? SkillTier.BEGINNER;
  }

  async getUserRankSnapshot(userId: string): Promise<UserRankSnapshot> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        skillTier: true,
        rankPointsTotal: true,
        rankPointsCompetitive: true,
        rankPointsAdjustment: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  async setUserRankPoints(
    userId: string,
    input: {
      rankPoints?: number;
      skillTier?: SkillTier;
    },
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        rankPointsCompetitive: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const thresholds = await this.getThresholds();

    let totalPoints = input.rankPoints;
    if (totalPoints == null) {
      if (!input.skillTier) {
        throw new BadRequestException('Rank points or skill tier is required');
      }
      totalPoints = this.getTierFloor(input.skillTier, thresholds);
    }

    if (!Number.isInteger(totalPoints) || totalPoints < 0) {
      throw new BadRequestException('Rank points must be a non-negative integer');
    }

    const resolvedTier = this.resolveTierForPoints(totalPoints, thresholds);
    if (input.skillTier && input.skillTier !== resolvedTier) {
      throw new BadRequestException('Provided skill tier does not match the configured threshold band for those points');
    }

    const adjustment = totalPoints - user.rankPointsCompetitive;

    return this.prisma.user.update({
      where: { id: userId },
      data: {
        skillTier: resolvedTier,
        rankPointsTotal: totalPoints,
        rankPointsAdjustment: adjustment,
      },
    });
  }

  async setBulkUserRankTier(userIds: string[], skillTier: SkillTier) {
    const thresholds = await this.getThresholds();
    const floor = this.getTierFloor(skillTier, thresholds);

    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, rankPointsCompetitive: true },
    });

    await this.prisma.$transaction(
      users.map((user) =>
        this.prisma.user.update({
          where: { id: user.id },
          data: {
            skillTier,
            rankPointsTotal: floor,
            rankPointsAdjustment: floor - user.rankPointsCompetitive,
          },
        }),
      ),
    );

    return { updatedCount: users.length };
  }

  async recalculateUserRankFromCompetition(userId: string, options?: { allowDemotion?: boolean }) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        skillTier: true,
        rankPointsAdjustment: true,
        rankPointsCompetitive: true,
        rankPointsTotal: true,
      },
    });

    if (!user) {
      return null;
    }

    const thresholds = await this.getThresholds();
    const competitivePoints = await this.calculateCompetitivePoints(userId);
    const totalPoints = Math.max(0, user.rankPointsAdjustment + competitivePoints);
    const resolvedTier = this.resolveTierForPoints(totalPoints, thresholds);
    const nextTier =
      options?.allowDemotion || this.compareSkillTiers(resolvedTier, user.skillTier) >= 0
        ? resolvedTier
        : user.skillTier;

    if (
      competitivePoints === user.rankPointsCompetitive &&
      totalPoints === user.rankPointsTotal &&
      nextTier === user.skillTier
    ) {
      return user;
    }

    return this.prisma.user.update({
      where: { id: userId },
      data: {
        rankPointsCompetitive: competitivePoints,
        rankPointsTotal: totalPoints,
        skillTier: nextTier,
      },
    });
  }

  async recalculateUsersFromCompetition(userIds: string[], options?: { allowDemotion?: boolean }) {
    const uniqueUserIds = [...new Set(userIds)];
    for (const userId of uniqueUserIds) {
      await this.recalculateUserRankFromCompetition(userId, options);
    }
  }

  resolveTierForPoints(points: number, thresholds: ThresholdInput[]) {
    const normalizedThresholds = this.validateThresholds(thresholds);
    const matched = normalizedThresholds.find((threshold) => {
      if (threshold.maxPoints == null) {
        return points >= threshold.minPoints;
      }

      return points >= threshold.minPoints && points <= threshold.maxPoints;
    });

    return matched?.tier ?? SkillTier.BEGINNER;
  }

  getTierFloor(tier: SkillTier, thresholds: ThresholdInput[]) {
    const normalizedThresholds = this.validateThresholds(thresholds);
    const threshold = normalizedThresholds.find((item) => item.tier === tier);
    if (!threshold) {
      throw new BadRequestException(`No threshold configured for ${tier}`);
    }

    return threshold.minPoints;
  }

  compareSkillTiers(a: SkillTier, b: SkillTier) {
    return TIER_ORDER[a] - TIER_ORDER[b];
  }

  private async promoteUsersAfterThresholdUpdate(thresholds: ThresholdInput[]) {
    const users = await this.prisma.user.findMany({
      select: {
        id: true,
        skillTier: true,
        rankPointsTotal: true,
      },
    });

    for (const user of users) {
      const resolvedTier = this.resolveTierForPoints(user.rankPointsTotal, thresholds);
      if (this.compareSkillTiers(resolvedTier, user.skillTier) <= 0) {
        continue;
      }

      await this.prisma.user.update({
        where: { id: user.id },
        data: { skillTier: resolvedTier },
      });
    }
  }

  private async calculateCompetitivePoints(userId: string) {
    const [leagueStats, championsLeagueMatches] = await Promise.all([
      this.prisma.playerStatistics.findMany({
        where: { userId },
        select: { points: true },
      }),
      this.prisma.championsLeagueMatch.findMany({
        where: {
          OR: [{ player1Id: userId }, { player2Id: userId }],
          status: ChampionsLeagueMatchStatus.COMPLETED,
          player1Score: { not: null },
          player2Score: { not: null },
        },
        select: {
          player1Id: true,
          player2Id: true,
          player1Score: true,
          player2Score: true,
          winnerId: true,
        },
      }),
    ]);

    const leaguePoints = leagueStats.reduce((sum, stat) => sum + stat.points, 0);
    const championsLeaguePoints = championsLeagueMatches.reduce((sum, match) => {
      if (match.player1Score == null || match.player2Score == null) {
        return sum;
      }

      if (match.player1Score === match.player2Score) {
        return sum + 1;
      }

      return match.winnerId === userId ? sum + 3 : sum;
    }, 0);

    return leaguePoints + championsLeaguePoints;
  }

  private validateThresholds(thresholds: ThresholdInput[]) {
    if (thresholds.length !== ORDERED_TIERS.length) {
      throw new BadRequestException('Exactly four rank thresholds are required');
    }

    const sortedThresholds = [...thresholds].sort((a, b) => a.minPoints - b.minPoints);

    sortedThresholds.forEach((threshold, index) => {
      const expectedTier = ORDERED_TIERS[index];
      if (threshold.tier !== expectedTier) {
        throw new BadRequestException('Rank thresholds must be defined in BEGINNER, INTERMEDIATE, ADVANCED, ELITE order');
      }

      if (threshold.maxPoints != null && threshold.maxPoints < threshold.minPoints) {
        throw new BadRequestException(`Invalid max points for ${threshold.tier}`);
      }

      if (index === 0 && threshold.minPoints !== 0) {
        throw new BadRequestException('BEGINNER must start at 0 points');
      }

      if (index < sortedThresholds.length - 1 && threshold.maxPoints == null) {
        throw new BadRequestException(`${threshold.tier} must define a maximum point value`);
      }

      if (index === sortedThresholds.length - 1 && threshold.maxPoints != null) {
        throw new BadRequestException('ELITE must be open-ended');
      }

      if (index > 0) {
        const previous = sortedThresholds[index - 1];
        const expectedMin = (previous.maxPoints ?? -1) + 1;
        if (threshold.minPoints !== expectedMin) {
          throw new BadRequestException('Rank thresholds must be contiguous and non-overlapping');
        }
      }
    });

    return sortedThresholds;
  }
}
