import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { ResultStatus, MatchStatus } from '@prisma/client';
import { RegistrationStatus } from '@prisma/client';
import { AchievementsService } from '../achievements/achievements.service';

const FINAL_RESULT_STATUSES: ResultStatus[] = [
  ResultStatus.CONFIRMED,
  ResultStatus.ADMIN_OVERRIDE,
];

@Injectable()
export class StatisticsRecalculationService {
  private readonly logger = new Logger(StatisticsRecalculationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly achievementsService: AchievementsService,
  ) {}

  /**
   * Recalculate statistics. Accepts either:
   * - A LeagueSeason id (per-league season; matches and stats are stored against this), or
   * - A top-level Season id (admin seasons page); resolves to all LeagueSeasons for leagues in that season and recalculates each.
   */
  async recalculateSeasonStatistics(seasonId: string): Promise<void> {
    this.logger.log(`Starting statistics recalculation for season ${seasonId}`);

    const leagueSeason = await this.prisma.leagueSeason.findUnique({
      where: { id: seasonId },
      include: { league: true },
    });

    if (leagueSeason) {
      await this.recalculateOneLeagueSeason(leagueSeason.id);
      return;
    }

    const topLevelSeason = await this.prisma.season.findUnique({
      where: { id: seasonId },
    });

    if (!topLevelSeason) {
      throw new NotFoundException(`Season ${seasonId} not found`);
    }

    const leaguesInSeason = await this.prisma.league.findMany({
      where: { seasonId },
      include: { leagueSeasons: true },
    });

    const leagueSeasonIds = leaguesInSeason.flatMap((l) => l.leagueSeasons.map((ls) => ls.id));
    if (leagueSeasonIds.length === 0) {
      this.logger.warn(`Season ${seasonId} has no league seasons, skipping recalc`);
      return;
    }

    for (const lsId of leagueSeasonIds) {
      await this.recalculateOneLeagueSeason(lsId);
    }
    this.logger.log(`Successfully recalculated statistics for ${leagueSeasonIds.length} league season(s) in season ${seasonId}`);
  }

  /**
   * Recalculate all statistics for a single LeagueSeason from scratch.
   * 1) Create standings with zeros for all approved league players (same source as generateFixtures).
   * 2) Update those rows from confirmed match results.
   */
  private async recalculateOneLeagueSeason(seasonId: string): Promise<void> {
    const season = await this.prisma.leagueSeason.findUnique({
      where: { id: seasonId },
      include: { league: true },
    });

    if (!season) {
      throw new NotFoundException(`League season ${seasonId} not found`);
    }

    const leagueId = season.leagueId;

    // Who gets a standings row: same as generateFixtures – approved registrations for this league.
    // Also include any player who appears in a fixture (in case registrations changed after fixtures).
    const approvedRegistrations = await this.prisma.leagueRegistration.findMany({
      where: { leagueId, status: RegistrationStatus.APPROVED },
      select: { userId: true },
    });
    const allPlayerIdsInSeason = new Set<string>(approvedRegistrations.map((r) => r.userId));

    const matchesInSeason = await this.prisma.match.findMany({
      where: { seasonId },
      select: { player1Id: true, player2Id: true },
    });
    for (const m of matchesInSeason) {
      allPlayerIdsInSeason.add(m.player1Id);
      allPlayerIdsInSeason.add(m.player2Id);
    }

    this.logger.log(
      `Season ${seasonId}: ${allPlayerIdsInSeason.size} players in standings (from approved registrations + fixtures)`,
    );

    // Get all finalized match results for this season
    const confirmedMatches = await this.prisma.match.findMany({
      where: {
        seasonId,
        status: MatchStatus.COMPLETED,
        result: {
          status: { in: FINAL_RESULT_STATUSES },
        },
      },
      include: {
        result: true,
      },
    });

    this.logger.log(`Found ${confirmedMatches.length} finalized matches for season ${seasonId}`);

    // Build stats map: start with zeros for every player (same source as generateFixtures), then apply confirmed match results
    const statsMap = new Map<string, {
      userId: string;
      leagueId: string;
      seasonId: string;
      matchesPlayed: number;
      wins: number;
      draws: number;
      losses: number;
      goalsFor: number;
      goalsAgainst: number;
      points: number;
    }>();

    // 1) Create zero standings for every approved league player (+ anyone in fixtures)
    for (const userId of allPlayerIdsInSeason) {
      const key = `${userId}-${leagueId}-${seasonId}`;
      statsMap.set(key, {
        userId,
        leagueId,
        seasonId,
        matchesPlayed: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        goalsFor: 0,
        goalsAgainst: 0,
        points: 0,
      });
    }

    // 2) Apply finalized match results on top (update the zero rows)
    for (const match of confirmedMatches) {
      if (!match.result) continue;

      const { player1Score, player2Score } = match.result;
      const { player1Id, player2Id, leagueId: matchLeagueId } = match;

      const player1Key = `${player1Id}-${matchLeagueId}-${seasonId}`;
      const player1Stats = statsMap.get(player1Key);
      if (player1Stats) {
        player1Stats.matchesPlayed += 1;
        player1Stats.goalsFor += player1Score;
        player1Stats.goalsAgainst += player2Score;
        if (player1Score > player2Score) {
          player1Stats.wins += 1;
          player1Stats.points += 3;
        } else if (player1Score === player2Score) {
          player1Stats.draws += 1;
          player1Stats.points += 1;
        } else {
          player1Stats.losses += 1;
        }
        statsMap.set(player1Key, player1Stats);
      }

      const player2Key = `${player2Id}-${matchLeagueId}-${seasonId}`;
      const player2Stats = statsMap.get(player2Key);
      if (player2Stats) {
        player2Stats.matchesPlayed += 1;
        player2Stats.goalsFor += player2Score;
        player2Stats.goalsAgainst += player1Score;
        if (player2Score > player1Score) {
          player2Stats.wins += 1;
          player2Stats.points += 3;
        } else if (player2Score === player1Score) {
          player2Stats.draws += 1;
          player2Stats.points += 1;
        } else {
          player2Stats.losses += 1;
        }
        statsMap.set(player2Key, player2Stats);
      }
    }

    // 3) Replace all statistics for this season with the new values
    await this.prisma.playerStatistics.deleteMany({
      where: { seasonId },
    });

    this.logger.log(`Deleted existing statistics for season ${seasonId}`);

    const statsArray = Array.from(statsMap.values());

    if (statsArray.length === 0 && allPlayerIdsInSeason.size > 0) {
      this.logger.error(
        `Recalc season ${seasonId}: had ${allPlayerIdsInSeason.size} players but statsMap is empty`,
      );
    }

    if (statsArray.length > 0) {
      await this.prisma.playerStatistics.createMany({
        data: statsArray,
        skipDuplicates: true,
      });
      this.logger.log(`Created ${statsArray.length} player statistics rows for season ${seasonId}`);
    }

    // Mark all finalized match results as processed
    const now = new Date();
    const matchIds = confirmedMatches.map(m => m.id);
    
    if (matchIds.length > 0) {
      // Get all match result IDs for these matches
      const matchResults = await this.prisma.matchResult.findMany({
        where: {
          matchId: { in: matchIds },
          status: { in: FINAL_RESULT_STATUSES },
        },
        select: { id: true },
      });

      if (matchResults.length > 0) {
        await this.prisma.matchResult.updateMany({
          where: {
            id: { in: matchResults.map(r => r.id) },
          },
          data: {
            statisticsProcessedAt: now,
          },
        });
      }
    }

    this.logger.log(`Successfully recalculated statistics for ${statsArray.length} players in season ${seasonId}`);

    await Promise.all(
      Array.from(allPlayerIdsInSeason).map((userId) =>
        this.achievementsService.evaluate(userId),
      ),
    );
  }

  /**
   * Recalculate statistics for a specific league across all seasons
   */
  async recalculateLeagueStatistics(leagueId: string): Promise<void> {
    this.logger.log(`Starting statistics recalculation for league ${leagueId}`);

    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      include: {
        leagueSeasons: {
          orderBy: { startDate: 'desc' },
        },
      },
    });

    if (!league) {
      throw new NotFoundException(`League ${leagueId} not found`);
    }

    if (league.leagueSeasons.length === 0) {
      this.logger.warn(`League ${leagueId} has no seasons, skipping recalc`);
      return;
    }

    // Recalculate each season (same order as getLeagueStandings: most recent first)
    for (const season of league.leagueSeasons) {
      await this.recalculateSeasonStatistics(season.id);
    }

    this.logger.log(`Successfully recalculated statistics for all seasons in league ${leagueId}`);
  }

  /**
   * Recalculate statistics for a specific match (useful when result changes)
   */
  async recalculateMatchStatistics(matchId: string): Promise<void> {
    this.logger.log(`Recalculating statistics for match ${matchId}`);

    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        result: true,
        season: true,
      },
    });

    if (!match) {
      throw new NotFoundException(`Match ${matchId} not found`);
    }

    if (!match.result || !FINAL_RESULT_STATUSES.includes(match.result.status)) {
      throw new BadRequestException(
        'Match result must be finalized to recalculate statistics',
      );
    }

    // Reverse old statistics if they were processed
    if (match.result.statisticsProcessedAt) {
      // Get the current result values
      const { player1Score, player2Score } = match.result;
      
      // Reverse the statistics
      await this.reverseMatchStatistics(
        matchId,
        match.leagueId,
        match.seasonId,
        match.player1Id,
        match.player2Id,
        player1Score,
        player2Score,
      );
    }

    // Recalculate the entire season to ensure consistency
    await this.recalculateSeasonStatistics(match.seasonId);

    this.logger.log(`Successfully recalculated statistics for match ${matchId}`);
  }

  /**
   * Reverse statistics for a specific match
   */
  private async reverseMatchStatistics(
    matchId: string,
    leagueId: string,
    seasonId: string,
    player1Id: string,
    player2Id: string,
    player1Score: number,
    player2Score: number,
  ): Promise<void> {
    const isWin1 = player1Score > player2Score;
    const isDraw = player1Score === player2Score;
    const isLoss1 = player1Score < player2Score;
    const points1 = isWin1 ? 3 : isDraw ? 1 : 0;

    // Reverse player1 stats
    const stats1 = await this.prisma.playerStatistics.findUnique({
      where: {
        userId_leagueId_seasonId: {
          userId: player1Id,
          leagueId,
          seasonId,
        },
      },
    });

    if (stats1) {
      await this.prisma.playerStatistics.update({
        where: { id: stats1.id },
        data: {
          matchesPlayed: Math.max(0, stats1.matchesPlayed - 1),
          wins: Math.max(0, stats1.wins - (isWin1 ? 1 : 0)),
          draws: Math.max(0, stats1.draws - (isDraw ? 1 : 0)),
          losses: Math.max(0, stats1.losses - (isLoss1 ? 1 : 0)),
          goalsFor: Math.max(0, stats1.goalsFor - player1Score),
          goalsAgainst: Math.max(0, stats1.goalsAgainst - player2Score),
          points: Math.max(0, stats1.points - points1),
        },
      });
    }

    // Reverse player2 stats
    const stats2 = await this.prisma.playerStatistics.findUnique({
      where: {
        userId_leagueId_seasonId: {
          userId: player2Id,
          leagueId,
          seasonId,
        },
      },
    });

    if (stats2) {
      const isWin2 = player2Score > player1Score;
      const points2 = isWin2 ? 3 : isDraw ? 1 : 0;

      await this.prisma.playerStatistics.update({
        where: { id: stats2.id },
        data: {
          matchesPlayed: Math.max(0, stats2.matchesPlayed - 1),
          wins: Math.max(0, stats2.wins - (isWin2 ? 1 : 0)),
          draws: Math.max(0, stats2.draws - (isDraw ? 1 : 0)),
          losses: Math.max(0, stats2.losses - (!isWin2 && !isDraw ? 1 : 0)),
          goalsFor: Math.max(0, stats2.goalsFor - player2Score),
          goalsAgainst: Math.max(0, stats2.goalsAgainst - player1Score),
          points: Math.max(0, stats2.points - points2),
        },
      });
    }
  }
}

