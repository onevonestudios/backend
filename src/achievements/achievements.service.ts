import { Injectable } from '@nestjs/common';
import {
  AchievementCode,
  ChampionsLeagueMatchStatus,
  NotificationType,
  PromotionType,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ACHIEVEMENT_DEFINITIONS } from './achievement-definitions';

@Injectable()
export class AchievementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async evaluate(userId: string) {
    const [existingAchievements, matchHistory, leagueStats, promotionCount, clMatches] =
      await Promise.all([
        this.prisma.userAchievement.findMany({
          where: { userId },
          select: { code: true },
        }),
        this.prisma.matchHistory.findMany({
          where: { userId },
          orderBy: { date: 'desc' },
          select: { result: true, score: true, date: true },
        }),
        this.prisma.playerStatistics.findMany({
          where: { userId },
          select: { goalsFor: true },
        }),
        this.prisma.promotionHistory.count({
          where: {
            userId,
            type: PromotionType.PROMOTION,
          },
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
            updatedAt: true,
          },
          orderBy: { updatedAt: 'desc' },
        }),
      ]);

    const existingCodes = new Set(existingAchievements.map((entry) => entry.code));
    const unlockedCodes = new Set<AchievementCode>();

    const combinedResults = [
      ...matchHistory.map((entry) => ({
        result: entry.result,
        score: entry.score ?? '0-0',
        date: entry.date,
      })),
      ...clMatches.map((entry) => {
        const isPlayer1 = entry.player1Id === userId;
        const goalsFor = isPlayer1 ? entry.player1Score ?? 0 : entry.player2Score ?? 0;
        const goalsAgainst = isPlayer1 ? entry.player2Score ?? 0 : entry.player1Score ?? 0;
        const result =
          entry.winnerId === userId
            ? 'win'
            : goalsFor === goalsAgainst
            ? 'draw'
            : 'loss';
        return {
          result,
          score: `${goalsFor}-${goalsAgainst}`,
          date: entry.updatedAt,
        };
      }),
    ].sort((a, b) => b.date.getTime() - a.date.getTime());

    let winStreak = 0;
    for (const entry of combinedResults) {
      if (entry.result === 'win') {
        winStreak += 1;
      } else {
        break;
      }
    }

    if (winStreak >= 5) {
      unlockedCodes.add(AchievementCode.WIN_STREAK_5);
    }

    const goalsFromHistory = combinedResults.reduce((total, entry) => {
      const [goalsFor] = entry.score.split('-').map((value) => parseInt(value, 10) || 0);
      return total + goalsFor;
    }, 0);
    const goalsFromStats = leagueStats.reduce((total, stat) => total + stat.goalsFor, 0);
    const totalGoals = Math.max(goalsFromHistory, goalsFromStats);

    if (totalGoals >= 50) {
      unlockedCodes.add(AchievementCode.GOALS_50);
    }

    const cleanSheets = combinedResults.reduce((total, entry) => {
      const scoreParts = entry.score.split('-').map((value) => parseInt(value, 10) || 0);
      return total + (scoreParts[1] === 0 ? 1 : 0);
    }, 0);

    if (cleanSheets >= 10) {
      unlockedCodes.add(AchievementCode.CLEAN_SHEETS_10);
    }

    if (promotionCount > 0) {
      unlockedCodes.add(AchievementCode.PROMOTION_ACHIEVED);
    }

    const newCodes = Array.from(unlockedCodes).filter((code) => !existingCodes.has(code));

    if (newCodes.length > 0) {
      await this.prisma.userAchievement.createMany({
        data: newCodes.map((code) => ({
          userId,
          code,
        })),
        skipDuplicates: true,
      });

      for (const code of newCodes) {
        const definition = ACHIEVEMENT_DEFINITIONS[code];
        await this.notificationsService.create({
          userId,
          type: NotificationType.ACHIEVEMENT_UNLOCKED,
          title: `Achievement Unlocked: ${definition.title}`,
          body: definition.description,
          linkUrl: '/stats',
          metadata: {
            code,
            icon: definition.icon,
          },
        });
      }
    }

    const achievements = await this.prisma.userAchievement.findMany({
      where: { userId },
      orderBy: { unlockedAt: 'desc' },
    });

    return achievements.map((achievement) => ({
      ...ACHIEVEMENT_DEFINITIONS[achievement.code],
      unlockedAt: achievement.unlockedAt,
    }));
  }

  async getAchievementsForUser(userId: string) {
    return this.evaluate(userId);
  }

  async getBadgeSummaryForUsers(userIds: string[]) {
    if (userIds.length === 0) {
      return [];
    }

    await Promise.all(
      Array.from(new Set(userIds)).map((userId) => this.evaluate(userId)),
    );

    const rows = await this.prisma.userAchievement.findMany({
      where: {
        userId: {
          in: Array.from(new Set(userIds)),
        },
      },
      orderBy: [{ unlockedAt: 'desc' }],
    });

    const grouped = new Map<
      string,
      Array<{
        code: AchievementCode;
        title: string;
        icon: string;
        unlockedAt: Date;
      }>
    >();

    for (const row of rows) {
      const current = grouped.get(row.userId) ?? [];
      if (current.length >= 2) {
        continue;
      }

      const definition = ACHIEVEMENT_DEFINITIONS[row.code];
      current.push({
        code: row.code,
        title: definition.title,
        icon: definition.icon,
        unlockedAt: row.unlockedAt,
      });
      grouped.set(row.userId, current);
    }

    return Array.from(grouped.entries()).map(([userId, badges]) => ({
      userId,
      badges,
    }));
  }
}
