import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { PromotionType, SeasonStatus } from '@prisma/client';
import { PromotionRelegationProcessedEvent } from '../common/events';

@Injectable()
export class PromotionRelegationService {
  constructor(
    private prisma: PrismaService,
    private eventEmitter: EventEmitter2,
  ) {}

  async processSeasonEnd(seasonId: string) {
    const season = await this.prisma.leagueSeason.findUnique({
      where: { id: seasonId },
      include: {
        league: true,
        playerStatistics: {
          include: {
            user: true,
          },
          orderBy: [
            { points: 'desc' },
            { goalsFor: 'desc' },
            { goalsAgainst: 'asc' },
          ],
        },
      },
    });

    if (!season) {
      throw new NotFoundException('Season not found');
    }

    if (season.status !== SeasonStatus.IN_PROGRESS) {
      throw new BadRequestException('Season is not in progress');
    }

    // Update season status
    await this.prisma.leagueSeason.update({
      where: { id: seasonId },
      data: {
        status: SeasonStatus.COMPLETED,
      },
    });

    const statistics = season.playerStatistics;
    const top3 = statistics.slice(0, 3);
    const bottom3 = statistics.slice(-3);

    // Process promotions
    for (const stat of top3) {
      await this.processPromotion(stat.userId, season.leagueId, seasonId);
    }

    // Process relegations
    for (const stat of bottom3) {
      await this.processRelegation(stat.userId, season.leagueId, seasonId);
    }

    return {
      message: 'Season end processed successfully',
      promotions: top3.length,
      relegations: bottom3.length,
    };
  }

  async processSeasonEndBulk(seasonIds: string[]): Promise<{
    processed: number;
    failed: number;
    results: Array<{
      seasonId: string;
      success: boolean;
      message?: string;
      promotions?: number;
      relegations?: number;
      error?: string;
    }>;
  }> {
    const results: Array<{
      seasonId: string;
      success: boolean;
      message?: string;
      promotions?: number;
      relegations?: number;
      error?: string;
    }> = [];

    for (const seasonId of seasonIds) {
      try {
        const data = await this.processSeasonEnd(seasonId);
        results.push({
          seasonId,
          success: true,
          message: data.message,
          promotions: data.promotions,
          relegations: data.relegations,
        });
      } catch (err: unknown) {
        const errorMessage =
          err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error';
        results.push({
          seasonId,
          success: false,
          error: errorMessage,
        });
      }
    }

    const processed = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success).length;
    return { processed, failed, results };
  }

  private async processPromotion(userId: string, currentLeagueId: string, seasonId: string) {
    const currentLeague = await this.prisma.league.findUnique({
      where: { id: currentLeagueId },
    });

    if (!currentLeague) {
      return;
    }

    // Find higher tier league
    // Use the highest tier from the league's tiers array for promotion logic
    const tierOrder = ['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ELITE'];
    const currentHighestTier = currentLeague.tiers.reduce((highest, tier) => {
      const currentIndex = tierOrder.indexOf(tier);
      const highestIndex = tierOrder.indexOf(highest);
      return currentIndex > highestIndex ? tier : highest;
    }, currentLeague.tiers[0]);
    
    const currentTierIndex = tierOrder.indexOf(currentHighestTier);

    if (currentTierIndex === tierOrder.length - 1) {
      // Already at highest tier
      return;
    }

    const nextTier = tierOrder[currentTierIndex + 1] as any;

    // Find a league that includes the next tier with same platform and game version
    const targetLeague = await this.prisma.league.findFirst({
      where: {
        tiers: { has: nextTier },
        platform: currentLeague.platform,
        gameVersion: currentLeague.gameVersion,
        status: LeagueStatus.REGISTRATION_OPEN,
      },
    });

    if (targetLeague) {
      // Create promotion history
      await this.prisma.promotionHistory.create({
        data: {
          userId,
          fromLeagueId: currentLeagueId,
          toLeagueId: targetLeague.id,
          seasonId,
          type: PromotionType.PROMOTION,
        },
      });

      // Register user in new league
      await this.prisma.leagueRegistration.create({
        data: {
          userId,
          leagueId: targetLeague.id,
          status: 'APPROVED',
          approvedAt: new Date(),
        },
      });

      // Emit promotion processed event
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        include: { profile: true },
      });

      if (user) {
        this.eventEmitter.emit(
          'promotion.relegation.processed',
          new PromotionRelegationProcessedEvent(
            userId,
            user.email,
            'promotion',
            targetLeague.name,
          ),
        );
      }
    }
  }

  private async processRelegation(userId: string, currentLeagueId: string, seasonId: string) {
    const currentLeague = await this.prisma.league.findUnique({
      where: { id: currentLeagueId },
    });

    if (!currentLeague) {
      return;
    }

    // Find lower tier league
    // Use the lowest tier from the league's tiers array for relegation logic
    const tierOrder = ['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ELITE'];
    const currentLowestTier = currentLeague.tiers.reduce((lowest, tier) => {
      const currentIndex = tierOrder.indexOf(tier);
      const lowestIndex = tierOrder.indexOf(lowest);
      return currentIndex < lowestIndex ? tier : lowest;
    }, currentLeague.tiers[0]);
    
    const currentTierIndex = tierOrder.indexOf(currentLowestTier);

    if (currentTierIndex === 0) {
      // Already at lowest tier
      return;
    }

    const previousTier = tierOrder[currentTierIndex - 1] as any;

    // Find a league that includes the previous tier with same platform and game version
    const targetLeague = await this.prisma.league.findFirst({
      where: {
        tiers: { has: previousTier },
        platform: currentLeague.platform,
        gameVersion: currentLeague.gameVersion,
        status: LeagueStatus.REGISTRATION_OPEN,
      },
    });

    if (targetLeague) {
      // Create relegation history
      await this.prisma.promotionHistory.create({
        data: {
          userId,
          fromLeagueId: currentLeagueId,
          toLeagueId: targetLeague.id,
          seasonId,
          type: PromotionType.RELEGATION,
        },
      });

      // Register user in new league
      await this.prisma.leagueRegistration.create({
        data: {
          userId,
          leagueId: targetLeague.id,
          status: 'APPROVED',
          approvedAt: new Date(),
        },
      });

      // Emit relegation processed event
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        include: { profile: true },
      });

      if (user && user.email) {
        this.eventEmitter.emit(
          'promotion.relegation.processed',
          new PromotionRelegationProcessedEvent(
            userId,
            user.email,
            'relegation',
            targetLeague.name,
          ),
        );
      }
    }
  }

  async getPromotionHistory(userId?: string, seasonId?: string) {
    const where: any = {};
    if (userId) where.userId = userId;
    if (seasonId) where.seasonId = seasonId;

    const history = await this.prisma.promotionHistory.findMany({
      where,
      include: {
        user: {
          include: {
            profile: true,
          },
        },
        fromLeague: true,
        toLeague: true,
        season: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return history;
  }
}

