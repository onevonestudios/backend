import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { ResultStatus, MatchStatus } from '@prisma/client';

@Injectable()
export class StatisticsRecalculationService {
  private readonly logger = new Logger(StatisticsRecalculationService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Recalculate all statistics for a specific season from scratch
   * This rebuilds PlayerStatistics based on all confirmed match results
   */
  async recalculateSeasonStatistics(seasonId: string): Promise<void> {
    this.logger.log(`Starting statistics recalculation for season ${seasonId}`);

    // Verify season exists (LeagueSeason - per-league season)
    const season = await this.prisma.leagueSeason.findUnique({
      where: { id: seasonId },
      include: {
        league: true,
      },
    });

    if (!season) {
      throw new NotFoundException(`Season ${seasonId} not found`);
    }

    // Get all confirmed match results for this season
    const confirmedMatches = await this.prisma.match.findMany({
      where: {
        seasonId,
        status: MatchStatus.COMPLETED,
        result: {
          status: ResultStatus.CONFIRMED,
        },
      },
      include: {
        result: true,
      },
    });

    this.logger.log(`Found ${confirmedMatches.length} confirmed matches for season ${seasonId}`);

    // Reset all statistics for this season
    await this.prisma.playerStatistics.deleteMany({
      where: { seasonId },
    });

    this.logger.log(`Deleted existing statistics for season ${seasonId}`);

    // Rebuild statistics from confirmed matches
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

    for (const match of confirmedMatches) {
      if (!match.result) continue;

      const { player1Score, player2Score } = match.result;
      const { player1Id, player2Id, leagueId } = match;

      // Process player1 stats
      const player1Key = `${player1Id}-${leagueId}-${seasonId}`;
      const player1Stats = statsMap.get(player1Key) || {
        userId: player1Id,
        leagueId,
        seasonId,
        matchesPlayed: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        goalsFor: 0,
        goalsAgainst: 0,
        points: 0,
      };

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

      // Process player2 stats
      const player2Key = `${player2Id}-${leagueId}-${seasonId}`;
      const player2Stats = statsMap.get(player2Key) || {
        userId: player2Id,
        leagueId,
        seasonId,
        matchesPlayed: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        goalsFor: 0,
        goalsAgainst: 0,
        points: 0,
      };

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

    // Bulk create/update statistics
    const statsArray = Array.from(statsMap.values());
    
    if (statsArray.length > 0) {
      await this.prisma.$transaction(
        statsArray.map((stats) =>
          this.prisma.playerStatistics.create({
            data: stats,
          })
        )
      );
    }

    // Mark all confirmed match results as processed
    const now = new Date();
    const matchIds = confirmedMatches.map(m => m.id);
    
    if (matchIds.length > 0) {
      // Get all match result IDs for these matches
      const matchResults = await this.prisma.matchResult.findMany({
        where: {
          matchId: { in: matchIds },
          status: ResultStatus.CONFIRMED,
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
  }

  /**
   * Recalculate statistics for a specific league across all seasons
   */
  async recalculateLeagueStatistics(leagueId: string): Promise<void> {
    this.logger.log(`Starting statistics recalculation for league ${leagueId}`);

    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      include: {
        leagueSeasons: true,
      },
    });

    if (!league) {
      throw new NotFoundException(`League ${leagueId} not found`);
    }

    // Recalculate each season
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

    if (!match.result || match.result.status !== ResultStatus.CONFIRMED) {
      throw new BadRequestException('Match result must be confirmed to recalculate statistics');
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

