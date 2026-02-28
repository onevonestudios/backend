import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

@Injectable()
export class StatisticsService {
  constructor(private prisma: PrismaService) {}

  async getLeagueStandings(leagueId: string, seasonId?: string) {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      include: {
        leagueSeasons: {
          orderBy: { startDate: 'desc' },
        },
      },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    const targetSeasonId = seasonId || league.leagueSeasons[0]?.id;

    if (!targetSeasonId) {
      throw new NotFoundException('No season found for this league');
    }

    const statistics = await this.prisma.playerStatistics.findMany({
      where: {
        leagueId,
        seasonId: targetSeasonId,
      },
      include: {
        user: {
          include: { profile: true },
        },
      },
      orderBy: [
        { points: 'desc' },
        { goalsFor: 'desc' },
        { goalsAgainst: 'asc' },
      ],
    });

    const standings = statistics.map((stat, index) => {
      const goalDifference = stat.goalsFor - stat.goalsAgainst;
      return {
        position: index + 1,
        player: {
          id: stat.user.id,
          displayName: stat.user.profile?.displayName || 'Unknown',
          avatarUrl: stat.user.profile?.avatarUrl,
        },
        matchesPlayed: stat.matchesPlayed,
        wins: stat.wins,
        draws: stat.draws,
        losses: stat.losses,
        goalsFor: stat.goalsFor,
        goalsAgainst: stat.goalsAgainst,
        goalDifference,
        points: stat.points,
        isPromotionZone: index < 3,
        isRelegationZone: index >= statistics.length - 3,
      };
    });

    return {
      league: { id: league.id, name: league.name, tiers: league.tiers },
      season: { id: targetSeasonId },
      standings,
    };
  }

  async getPlayerStatistics(userId: string, leagueId?: string, seasonId?: string) {
    const where: { userId: string; leagueId?: string; seasonId?: string } = { userId };
    if (leagueId) where.leagueId = leagueId;
    if (seasonId) where.seasonId = seasonId;

    const statistics = await this.prisma.playerStatistics.findMany({
      where,
      include: { league: true, season: true },
      orderBy: { points: 'desc' },
    });

    return statistics.map((stat) => ({
      ...stat,
      goalDifference: stat.goalsFor - stat.goalsAgainst,
      winRate: stat.matchesPlayed > 0 ? (stat.wins / stat.matchesPlayed) * 100 : 0,
    }));
  }

  async getMatchHistory(userId: string, limit: number = 20) {
    return this.prisma.matchHistory.findMany({
      where: { userId },
      include: {
        match: {
          include: {
            player1: { include: { profile: true } },
            player2: { include: { profile: true } },
            league: true,
          },
        },
      },
      orderBy: { date: 'desc' },
      take: limit,
    });
  }

  async getHeadToHead(userId: string, opponentId: string) {
    const matches = await this.prisma.matchHistory.findMany({
      where: { userId, opponentId },
      include: { match: { include: { result: true } } },
    });

    return {
      totalMatches: matches.length,
      wins: matches.filter((m) => m.result === 'win').length,
      draws: matches.filter((m) => m.result === 'draw').length,
      losses: matches.filter((m) => m.result === 'loss').length,
      matches,
    };
  }

  async getSeasonStatistics(seasonId: string) {
    const season = await this.prisma.leagueSeason.findUnique({
      where: { id: seasonId },
      include: {
        league: true,
        playerStatistics: {
          include: { user: { include: { profile: true } } },
        },
      },
    });

    if (!season) {
      throw new NotFoundException('Season not found');
    }

    const totalMatches = await this.prisma.match.count({
      where: { seasonId, status: 'COMPLETED' },
    });

    const totalGoals = season.playerStatistics.reduce((sum, stat) => sum + stat.goalsFor, 0);

    return {
      season: { id: season.id, startDate: season.startDate, endDate: season.endDate, status: season.status },
      league: { id: season.league.id, name: season.league.name, tiers: season.league.tiers },
      totalMatches,
      totalGoals,
      totalPlayers: season.playerStatistics.length,
      averageGoalsPerMatch: totalMatches > 0 ? totalGoals / totalMatches : 0,
    };
  }

  async getCareerTotals(userId: string) {
    const championsLeaguesPlayed = await this.prisma.championsLeagueParticipant.count({
      where: { userId },
    });

    const championsLeaguesWon = await this.prisma.championsLeagueMatch.count({
      where: {
        winnerId: userId,
        round: 'FINAL',
        status: 'COMPLETED',
      },
    });

    const userStats = await this.prisma.playerStatistics.findMany({
      where: { userId },
      include: { season: true },
    });

    const leaguesPlayed = userStats.length;

    let leaguesWon = 0;
    const completedStats = userStats.filter((s) => s.season.status === 'COMPLETED');

    for (const stat of completedStats) {
      const betterPlayer = await this.prisma.playerStatistics.findFirst({
        where: {
          leagueId: stat.leagueId,
          seasonId: stat.seasonId,
          OR: [
            { points: { gt: stat.points } },
            { points: stat.points, goalsFor: { gt: stat.goalsFor } },
            {
              points: stat.points,
              goalsFor: stat.goalsFor,
              goalsAgainst: { lt: stat.goalsAgainst },
            },
          ],
        },
      });
      if (!betterPlayer) {
        leaguesWon++;
      }
    }

    return {
      championsLeaguesPlayed,
      championsLeaguesWon,
      leaguesPlayed,
      leaguesWon,
    };
  }
}
