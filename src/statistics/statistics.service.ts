import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import {
  ChampionsLeagueMatchStatus,
  MatchStatus,
  ResultStatus,
} from '@prisma/client';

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
      orderBy: [{ points: 'desc' }, { goalsFor: 'desc' }, { goalsAgainst: 'asc' }],
    });

    const sortedStatistics = [...statistics].sort((a, b) => {
      if (b.points !== a.points) {
        return b.points - a.points;
      }

      const goalDifferenceA = a.goalsFor - a.goalsAgainst;
      const goalDifferenceB = b.goalsFor - b.goalsAgainst;
      if (goalDifferenceB !== goalDifferenceA) {
        return goalDifferenceB - goalDifferenceA;
      }

      if (b.goalsFor !== a.goalsFor) {
        return b.goalsFor - a.goalsFor;
      }

      return a.user.profile?.displayName
        ?.localeCompare(b.user.profile?.displayName ?? 'Unknown') ?? 0;
    });

    const standings = sortedStatistics.map((stat, index) => {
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
        isRelegationZone: index >= sortedStatistics.length - 3,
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
    const [leagueHistory, clMatches] = await Promise.all([
      this.prisma.matchHistory.findMany({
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
      }),
      this.prisma.championsLeagueMatch.findMany({
        where: {
          OR: [{ player1Id: userId }, { player2Id: userId }],
          status: ChampionsLeagueMatchStatus.COMPLETED,
          player1Score: { not: null },
          player2Score: { not: null },
        },
        include: {
          player1: { include: { profile: true } },
          player2: { include: { profile: true } },
          championsLeague: { select: { id: true, name: true } },
        },
        orderBy: { updatedAt: 'desc' },
      }),
    ]);

    const clEntries = clMatches.map((m) => {
      const isPlayer1 = m.player1Id === userId;
      const opponentId = isPlayer1 ? m.player2Id! : m.player1Id!;
      const userScore = isPlayer1 ? m.player1Score! : m.player2Score!;
      const oppScore = isPlayer1 ? m.player2Score! : m.player1Score!;
      let result: 'win' | 'draw' | 'loss' = 'draw';
      if (m.winnerId === userId) result = 'win';
      else if (m.winnerId === opponentId) result = 'loss';
      else if (m.winnerId) result = 'loss';

      return {
        id: `cl-${m.id}`,
        userId,
        matchId: '',
        opponentId,
        result,
        score: `${userScore}-${oppScore}`,
        date: m.updatedAt,
        createdAt: m.createdAt,
        match: {
          player1: m.player1,
          player2: m.player2,
          league: null,
        },
        championsLeague: m.championsLeague,
      };
    });

    const combined = [
      ...leagueHistory.map((h) => ({ ...h, championsLeague: undefined as { id: string; name: string } | undefined })),
      ...clEntries,
    ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    return combined.slice(0, limit);
  }

  private async buildHeadToHead(userId: string, opponentId: string) {
    const [leagueMatches, clMatches] = await Promise.all([
      this.prisma.matchHistory.findMany({
        where: { userId, opponentId },
        include: { match: { include: { result: true } } },
      }),
      this.prisma.championsLeagueMatch.findMany({
        where: {
          OR: [
            { player1Id: userId, player2Id: opponentId },
            { player1Id: opponentId, player2Id: userId },
          ],
          status: ChampionsLeagueMatchStatus.COMPLETED,
          player1Score: { not: null },
          player2Score: { not: null },
        },
        include: { championsLeague: { select: { name: true } } },
      }),
    ]);

    const clMapped = clMatches.map((m) => {
      const isPlayer1 = m.player1Id === userId;
      const userScore = isPlayer1 ? m.player1Score! : m.player2Score!;
      const oppScore = isPlayer1 ? m.player2Score! : m.player1Score!;
      let result: 'win' | 'draw' | 'loss' = 'draw';
      if (m.winnerId === userId) result = 'win';
      else if (m.winnerId === opponentId) result = 'loss';

      return {
        id: `cl-${m.id}`,
        userId,
        opponentId,
        result,
        score: `${userScore}-${oppScore}`,
        date: m.updatedAt,
        match: { league: { name: m.championsLeague.name } },
      };
    });

    const matches = [...leagueMatches, ...clMapped].sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );

    return {
      totalMatches: matches.length,
      wins: matches.filter((m) => m.result === 'win').length,
      draws: matches.filter((m) => m.result === 'draw').length,
      losses: matches.filter((m) => m.result === 'loss').length,
      matches,
    };
  }

  async getHeadToHead(userId: string, opponentId: string) {
    return this.buildHeadToHead(userId, opponentId);
  }

  async getPublicHeadToHead(player1Id: string, player2Id: string) {
    return this.buildHeadToHead(player1Id, player2Id);
  }

  /**
   * Public H2H overview: per-player summaries (left/right), mutual meetings, and recent matches vs others.
   * Scores in mutual meetings are always player1Goals–player2Goals (player1 = first route param).
   */
  async getPublicHeadToHeadFull(player1Id: string, player2Id: string) {
    const [user1, user2] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: player1Id },
        include: { profile: true },
      }),
      this.prisma.user.findUnique({
        where: { id: player2Id },
        include: { profile: true },
      }),
    ]);

    if (!user1 || !user2) {
      throw new NotFoundException('One or both players were not found');
    }

    const displayName = (u: typeof user1) => u.profile?.displayName?.trim() || 'Player';

    const [
      combined1,
      combined2,
      history1Bottom,
      history2Bottom,
      history1Form,
      history2Form,
      mutualRaw,
    ] = await Promise.all([
      this.getMyCombinedStatistics(player1Id),
      this.getMyCombinedStatistics(player2Id),
      this.getMatchHistory(player1Id, 15),
      this.getMatchHistory(player2Id, 15),
      this.getMatchHistory(player1Id, 100),
      this.getMatchHistory(player2Id, 100),
      this.buildMutualMeetingsPublic(player1Id, player2Id),
    ]);

    return {
      player1: {
        id: player1Id,
        displayName: displayName(user1),
        summary: {
          formGuide: this.computeFormGuideFromHistory(history1Form, 5),
          winRate: combined1.winRate,
          highestWinMargin: this.computeHighestWinMargin(history1Form),
          totalGoals: combined1.goalsFor,
          matchesPlayed: combined1.matchesPlayed,
          wins: combined1.wins,
          draws: combined1.draws,
          losses: combined1.losses,
        },
        recentVersusOthers: this.mapHistoryToPublicOpponentRows(history1Bottom, player1Id),
      },
      player2: {
        id: player2Id,
        displayName: displayName(user2),
        summary: {
          formGuide: this.computeFormGuideFromHistory(history2Form, 5),
          winRate: combined2.winRate,
          highestWinMargin: this.computeHighestWinMargin(history2Form),
          totalGoals: combined2.goalsFor,
          matchesPlayed: combined2.matchesPlayed,
          wins: combined2.wins,
          draws: combined2.draws,
          losses: combined2.losses,
        },
        recentVersusOthers: this.mapHistoryToPublicOpponentRows(history2Bottom, player2Id),
      },
      mutualMeetings: mutualRaw,
    };
  }

  private parseUserPerspectiveScore(score: string): { userGoals: number; oppGoals: number } | null {
    const parts = score.split('-').map((s) => s.trim());
    if (parts.length !== 2) return null;
    const userGoals = Number(parts[0]);
    const oppGoals = Number(parts[1]);
    if (Number.isNaN(userGoals) || Number.isNaN(oppGoals)) return null;
    return { userGoals, oppGoals };
  }

  private computeFormGuideFromHistory(
    history: Awaited<ReturnType<StatisticsService['getMatchHistory']>>,
    count: number,
  ): Array<'W' | 'D' | 'L'> {
    const sorted = [...history].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const last = sorted.slice(-count);
    return last.map((m) => {
      if (m.result === 'win') return 'W';
      if (m.result === 'loss') return 'L';
      return 'D';
    });
  }

  private computeHighestWinMargin(history: Awaited<ReturnType<StatisticsService['getMatchHistory']>>): number {
    let max = 0;
    for (const m of history) {
      if (m.result !== 'win') continue;
      const parsed = this.parseUserPerspectiveScore(m.score);
      if (!parsed) continue;
      const margin = parsed.userGoals - parsed.oppGoals;
      if (margin > max) max = margin;
    }
    return max;
  }

  private mapHistoryToPublicOpponentRows(
    history: Awaited<ReturnType<StatisticsService['getMatchHistory']>>,
    selfId: string,
  ) {
    return history.map((entry) => {
      const m = entry.match as
        | {
            player1?: { id?: string; profile?: { displayName?: string | null } };
            player2?: { id?: string; profile?: { displayName?: string | null } };
            league?: { name?: string } | null;
          }
        | undefined;
      let opponentName = 'Opponent';
      if (m?.player1 && m?.player2) {
        const id1 = m.player1.id;
        const id2 = m.player2.id;
        if (id1 === entry.opponentId) opponentName = m.player1.profile?.displayName?.trim() || 'Opponent';
        else if (id2 === entry.opponentId) opponentName = m.player2.profile?.displayName?.trim() || 'Opponent';
        else {
          opponentName =
            id1 === selfId
              ? m.player2.profile?.displayName?.trim() || 'Opponent'
              : m.player1.profile?.displayName?.trim() || 'Opponent';
        }
      }

      const leagueName = m?.league?.name;
      const cl = (entry as { championsLeague?: { name?: string } }).championsLeague;

      return {
        id: entry.id,
        date: new Date(entry.date).toISOString(),
        score: entry.score,
        opponentDisplayName: opponentName,
        leagueName: leagueName ?? null,
        championsLeagueName: cl?.name ?? null,
      };
    });
  }

  private async buildMutualMeetingsPublic(player1Id: string, player2Id: string) {
    const finalizedLeagueResultStatuses: ResultStatus[] = [
      ResultStatus.CONFIRMED,
      ResultStatus.ADMIN_OVERRIDE,
    ];

    const [leagueMatches, mutualLeagueMatches, clMatches] = await Promise.all([
      this.prisma.matchHistory.findMany({
        where: { userId: player1Id, opponentId: player2Id },
        include: {
          match: {
            include: {
              league: { select: { name: true } },
            },
          },
        },
        orderBy: { date: 'desc' },
      }),
      this.prisma.match.findMany({
        where: {
          OR: [
            { player1Id: player1Id, player2Id: player2Id },
            { player1Id: player2Id, player2Id: player1Id },
          ],
          status: MatchStatus.COMPLETED,
          result: {
            status: { in: finalizedLeagueResultStatuses },
          },
        },
        include: {
          result: true,
          league: { select: { name: true } },
        },
        orderBy: { scheduledDate: 'desc' },
      }),
      this.prisma.championsLeagueMatch.findMany({
        where: {
          OR: [
            { player1Id: player1Id, player2Id: player2Id },
            { player1Id: player2Id, player2Id: player1Id },
          ],
          status: ChampionsLeagueMatchStatus.COMPLETED,
          player1Score: { not: null },
          player2Score: { not: null },
        },
        include: { championsLeague: { select: { name: true } } },
        orderBy: { updatedAt: 'desc' },
      }),
    ]);

    const historyMatchIds = new Set(leagueMatches.map((row) => row.matchId));

    const leagueRows = leagueMatches.map((row) => {
      const parsed = this.parseUserPerspectiveScore(row.score);
      const p1Goals = parsed?.userGoals ?? 0;
      const p2Goals = parsed?.oppGoals ?? 0;
      return {
        id: row.id,
        date: new Date(row.date).toISOString(),
        player1Goals: p1Goals,
        player2Goals: p2Goals,
        leagueName: row.match?.league?.name ?? null,
        championsLeagueName: null as string | null,
      };
    });

    const fromFixturesOnly = mutualLeagueMatches.filter((m) => !historyMatchIds.has(m.id));
    const supplementRows = fromFixturesOnly.map((m) => {
      const r = m.result!;
      const p1IsRouteP1 = m.player1Id === player1Id;
      const player1Goals = p1IsRouteP1 ? r.player1Score : r.player2Score;
      const player2Goals = p1IsRouteP1 ? r.player2Score : r.player1Score;
      return {
        id: `match-${m.id}`,
        date: new Date(m.scheduledDate).toISOString(),
        player1Goals,
        player2Goals,
        leagueName: m.league?.name ?? null,
        championsLeagueName: null as string | null,
      };
    });

    const clRows = clMatches.map((m) => {
      const p1Goals = m.player1Id === player1Id ? m.player1Score! : m.player2Score!;
      const p2Goals = m.player1Id === player1Id ? m.player2Score! : m.player1Score!;
      return {
        id: `cl-${m.id}`,
        date: new Date(m.updatedAt).toISOString(),
        player1Goals: p1Goals,
        player2Goals: p2Goals,
        leagueName: null as string | null,
        championsLeagueName: m.championsLeague.name,
      };
    });

    return [...leagueRows, ...supplementRows, ...clRows].sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );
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

  async getMyCombinedStatistics(userId: string) {
    const [leagueStats, clMatches] = await Promise.all([
      this.prisma.playerStatistics.findMany({ where: { userId } }),
      this.prisma.championsLeagueMatch.findMany({
        where: {
          OR: [{ player1Id: userId }, { player2Id: userId }],
          status: ChampionsLeagueMatchStatus.COMPLETED,
          player1Score: { not: null },
          player2Score: { not: null },
        },
      }),
    ]);

    let matchesPlayed = leagueStats.reduce((acc, s) => acc + s.matchesPlayed, 0);
    let wins = leagueStats.reduce((acc, s) => acc + s.wins, 0);
    let draws = leagueStats.reduce((acc, s) => acc + s.draws, 0);
    let losses = leagueStats.reduce((acc, s) => acc + s.losses, 0);
    let goalsFor = leagueStats.reduce((acc, s) => acc + s.goalsFor, 0);

    for (const m of clMatches) {
      matchesPlayed += 1;
      const isPlayer1 = m.player1Id === userId;
      const opponentId = isPlayer1 ? m.player2Id : m.player1Id;
      goalsFor += isPlayer1 ? m.player1Score! : m.player2Score!;
      if (m.winnerId === userId) wins += 1;
      else if (m.winnerId === opponentId) losses += 1;
      else draws += 1;
    }

    const winRate = matchesPlayed > 0 ? Math.round((wins / matchesPlayed) * 100) : 0;

    return { matchesPlayed, wins, draws, losses, goalsFor, winRate };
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
