import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../email/email.service';
import { MatchResultSubmittedEvent, MatchResultConfirmedEvent } from '../events';
import { RankingService } from '../../ranking/ranking.service';
import { AchievementsService } from '../../achievements/achievements.service';
import { StatisticsRecalculationService } from '../../statistics/statistics-recalculation.service';

@Injectable()
export class MatchListener {
  private readonly logger = new Logger(MatchListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly rankingService: RankingService,
    private readonly achievementsService: AchievementsService,
    private readonly statisticsRecalculation: StatisticsRecalculationService,
  ) {}

  @OnEvent('match.result.submitted')
  async handleMatchResultSubmitted(event: MatchResultSubmittedEvent) {
    this.logger.log(`Handling match.result.submitted event for match ${event.matchId}`);

    try {
      const match = await this.prisma.match.findUnique({
        where: { id: event.matchId },
        include: {
          player1: { include: { profile: true } },
          player2: { include: { profile: true } },
        },
      });

      if (!match) {
        this.logger.error(`Match ${event.matchId} not found`);
        return;
      }

      const opponent = event.submittedBy === event.player1Id ? match.player2 : match.player1;
      const submitter = event.submittedBy === event.player1Id ? match.player1 : match.player2;
      const scoreDisplay = `${event.player1Score}-${event.player2Score}`;

      if (opponent.email) {
        await this.emailService.sendMatchResultConfirmationRequest(
          opponent.email,
          submitter.profile?.displayName || 'Opponent',
          scoreDisplay,
        );
        this.logger.log(`Match result confirmation request sent to ${opponent.email}`);
      }
    } catch (error) {
      this.logger.error(`Failed to handle match.result.submitted: ${error.message}`);
    }
  }

  @OnEvent('match.result.confirmed')
  async handleMatchResultConfirmed(event: MatchResultConfirmedEvent) {
    this.logger.log(`Handling match.result.confirmed event for match ${event.matchId}`);

    try {
      // FC Mobile daily matches score weekly points only; they must not touch console stats or rank.
      const mobileDailyMatch = await this.prisma.mobileDailyMatch.findUnique({
        where: { matchId: event.matchId },
        select: { id: true },
      });
      if (mobileDailyMatch) {
        return;
      }

      // Check if statistics have already been processed for this result
      const matchResult = await this.prisma.matchResult.findUnique({
        where: { matchId: event.matchId },
      });

      if (!matchResult) {
        this.logger.error(`Match result not found for match ${event.matchId}`);
        return;
      }

      // Check if this match was previously processed by checking match history.
      // Load P1's history entry (if it exists) to get the previously recorded scores.
      const existingHistory = await this.prisma.matchHistory.findFirst({
        where: { matchId: event.matchId, userId: event.player1Id },
      });
      // Fallback: if no P1 history row, try any row for this match
      const existingHistoryAny = existingHistory ?? await this.prisma.matchHistory.findFirst({
        where: { matchId: event.matchId },
      });

      // Parse the OLD scores from history. IMPORTANT: the auto-approve path
      // upserts the new score to the DB BEFORE emitting this event, so
      // matchResult.player1Score/player2Score already shows the new score.
      // We must compare the event against history, not against the current DB state.
      let oldPlayer1Score: number | null = null;
      let oldPlayer2Score: number | null = null;

      if (existingHistoryAny) {
        const scoreParts = existingHistoryAny.score.split('-');
        if (scoreParts.length === 2) {
          const isP1History = existingHistoryAny.userId === event.player1Id;
          oldPlayer1Score = parseInt(isP1History ? scoreParts[0] : scoreParts[1], 10);
          oldPlayer2Score = parseInt(isP1History ? scoreParts[1] : scoreParts[0], 10);
        }
      }

      // Score is unchanged if both history and current DB show the same score as the event.
      const historyMatchesEvent =
        oldPlayer1Score === null ||
        (oldPlayer1Score === event.player1Score && oldPlayer2Score === event.player2Score);

      if (matchResult.statisticsProcessedAt || existingHistoryAny) {
        const resultUnchanged =
          historyMatchesEvent &&
          matchResult.player1Score === event.player1Score &&
          matchResult.player2Score === event.player2Score &&
          matchResult.status === 'CONFIRMED';

        if (resultUnchanged && matchResult.statisticsProcessedAt) {
          this.logger.log(`Statistics already processed for match ${event.matchId}, skipping...`);
          return;
        }

        // Score changed (e.g. VOD override) — reverse the previously recorded stats
        // then apply the new score below.
        const prevP1 = oldPlayer1Score ?? matchResult.player1Score;
        const prevP2 = oldPlayer2Score ?? matchResult.player2Score;

        this.logger.log(
          `Score corrected for match ${event.matchId}: reversing old stats (${prevP1}-${prevP2}) → new (${event.player1Score}-${event.player2Score})...`,
        );
        await this.reverseStatistics(
          event.matchId,
          event.leagueId,
          event.seasonId,
          event.player1Id,
          event.player2Id,
          prevP1,
          prevP2,
        );
      }

      // Update statistics with new result
      await this.updateStatistics(
        event.matchId,
        event.leagueId,
        event.seasonId,
        event.player1Id,
        event.player2Id,
        event.player1Score,
        event.player2Score,
      );

      // Mark statistics as processed
      await this.prisma.matchResult.update({
        where: { matchId: event.matchId },
        data: { statisticsProcessedAt: new Date() },
      });

      await this.rankingService.recalculateUsersFromCompetition([
        event.player1Id,
        event.player2Id,
      ]);

      // When a score was corrected (e.g. by VOD override), run a full standings
      // recalculation for the season so the league table is guaranteed accurate.
      if (!historyMatchesEvent) {
        this.logger.log(
          `VOD score override detected for match ${event.matchId} — running full standings recalculation...`,
        );
        try {
          await this.statisticsRecalculation.recalculateMatchStatistics(event.matchId);
        } catch (recalcErr) {
          this.logger.error(
            `Full standings recalculation failed for match ${event.matchId}: ${recalcErr.message}`,
          );
        }
      }

      await Promise.all([
        this.achievementsService.evaluate(event.player1Id),
        this.achievementsService.evaluate(event.player2Id),
      ]);

      this.logger.log(`Statistics updated for match ${event.matchId}`);
    } catch (error) {
      this.logger.error(`Failed to handle match.result.confirmed: ${error.message}`);
    }
  }

  /**
   * Reverse statistics for a match result (used when result changes)
   */
  private async reverseStatistics(
    matchId: string,
    leagueId: string,
    seasonId: string,
    player1Id: string,
    player2Id: string,
    player1Score: number,
    player2Score: number,
  ) {
    // Reverse statistics for player1 (subtract instead of add)
    await this.updatePlayerStatistics(
      player1Id,
      leagueId,
      seasonId,
      player1Score,
      player2Score,
      true, // reverse = true
    );

    // Reverse statistics for player2
    await this.updatePlayerStatistics(
      player2Id,
      leagueId,
      seasonId,
      player2Score,
      player1Score,
      true, // reverse = true
    );

    // Delete match history entries for this match
    await this.prisma.matchHistory.deleteMany({
      where: { matchId },
    });
  }

  private async updateStatistics(
    matchId: string,
    leagueId: string,
    seasonId: string,
    player1Id: string,
    player2Id: string,
    player1Score: number,
    player2Score: number,
  ) {
    // Update or create statistics for player1
    await this.updatePlayerStatistics(
      player1Id,
      leagueId,
      seasonId,
      player1Score,
      player2Score,
      false, // reverse = false
    );

    // Update or create statistics for player2
    await this.updatePlayerStatistics(
      player2Id,
      leagueId,
      seasonId,
      player2Score,
      player1Score,
      false, // reverse = false
    );

    // Create match history entries (check for duplicates first)
    await this.createMatchHistoryIfNotExists(matchId, player1Id, player2Id, player1Score, player2Score);
    await this.createMatchHistoryIfNotExists(matchId, player2Id, player1Id, player2Score, player1Score);
  }

  private async updatePlayerStatistics(
    userId: string,
    leagueId: string,
    seasonId: string,
    goalsFor: number,
    goalsAgainst: number,
    reverse: boolean = false,
  ) {
    const existing = await this.prisma.playerStatistics.findUnique({
      where: {
        userId_leagueId_seasonId: {
          userId,
          leagueId,
          seasonId,
        },
      },
    });

    const isWin = goalsFor > goalsAgainst;
    const isDraw = goalsFor === goalsAgainst;
    const isLoss = goalsFor < goalsAgainst;
    const points = isWin ? 3 : isDraw ? 1 : 0;

    const multiplier = reverse ? -1 : 1;

    if (existing) {
      // Ensure we don't go below zero when reversing
      const newMatchesPlayed = Math.max(0, existing.matchesPlayed + multiplier * 1);
      const newWins = Math.max(0, existing.wins + multiplier * (isWin ? 1 : 0));
      const newDraws = Math.max(0, existing.draws + multiplier * (isDraw ? 1 : 0));
      const newLosses = Math.max(0, existing.losses + multiplier * (isLoss ? 1 : 0));
      const newGoalsFor = Math.max(0, existing.goalsFor + multiplier * goalsFor);
      const newGoalsAgainst = Math.max(0, existing.goalsAgainst + multiplier * goalsAgainst);
      const newPoints = Math.max(0, existing.points + multiplier * points);

      await this.prisma.playerStatistics.update({
        where: { id: existing.id },
        data: {
          matchesPlayed: newMatchesPlayed,
          wins: newWins,
          draws: newDraws,
          losses: newLosses,
          goalsFor: newGoalsFor,
          goalsAgainst: newGoalsAgainst,
          points: newPoints,
        },
      });
    } else if (!reverse) {
      // Only create if not reversing (can't reverse stats that don't exist)
      await this.prisma.playerStatistics.create({
        data: {
          userId,
          leagueId,
          seasonId,
          matchesPlayed: 1,
          wins: isWin ? 1 : 0,
          draws: isDraw ? 1 : 0,
          losses: isLoss ? 1 : 0,
          goalsFor,
          goalsAgainst,
          points,
        },
      });
    }
  }

  private async createMatchHistoryIfNotExists(
    matchId: string,
    userId: string,
    opponentId: string,
    userScore: number,
    opponentScore: number,
  ) {
    // Check if match history already exists
    const existing = await this.prisma.matchHistory.findFirst({
      where: {
        userId,
        matchId,
      },
    });

    if (existing) {
      // Update existing entry
      const result = userScore > opponentScore ? 'win' : userScore < opponentScore ? 'loss' : 'draw';
      const score = `${userScore}-${opponentScore}`;

      await this.prisma.matchHistory.update({
        where: { id: existing.id },
        data: {
          opponentId,
          result,
          score,
          date: new Date(),
        },
      });
    } else {
      // Create new entry
      const result = userScore > opponentScore ? 'win' : userScore < opponentScore ? 'loss' : 'draw';
      const score = `${userScore}-${opponentScore}`;

      await this.prisma.matchHistory.create({
        data: {
          userId,
          matchId,
          opponentId,
          result,
          score,
          date: new Date(),
        },
      });
    }
  }
}

