import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../email/email.service';
import { MatchResultSubmittedEvent, MatchResultConfirmedEvent } from '../events';

@Injectable()
export class MatchListener {
  private readonly logger = new Logger(MatchListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
  ) {}

  @OnEvent('match.result.submitted')
  async handleMatchResultSubmitted(event: MatchResultSubmittedEvent) {
    this.logger.log(`Handling match.result.submitted event for match ${event.matchId}`);

    try {
      const match = await (this.prisma as any).match.findUnique({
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
      // Update statistics
      await this.updateStatistics(
        event.matchId,
        event.leagueId,
        event.seasonId,
        event.player1Id,
        event.player2Id,
        event.player1Score,
        event.player2Score,
      );
      this.logger.log(`Statistics updated for match ${event.matchId}`);
    } catch (error) {
      this.logger.error(`Failed to handle match.result.confirmed: ${error.message}`);
    }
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
    );

    // Update or create statistics for player2
    await this.updatePlayerStatistics(
      player2Id,
      leagueId,
      seasonId,
      player2Score,
      player1Score,
    );

    // Create match history entries
    await this.createMatchHistory(matchId, player1Id, player2Id, player1Score, player2Score);
    await this.createMatchHistory(matchId, player2Id, player1Id, player2Score, player1Score);
  }

  private async updatePlayerStatistics(
    userId: string,
    leagueId: string,
    seasonId: string,
    goalsFor: number,
    goalsAgainst: number,
  ) {
    const existing = await (this.prisma as any).playerStatistics.findUnique({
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

    if (existing) {
      await (this.prisma as any).playerStatistics.update({
        where: { id: existing.id },
        data: {
          matchesPlayed: existing.matchesPlayed + 1,
          wins: existing.wins + (isWin ? 1 : 0),
          draws: existing.draws + (isDraw ? 1 : 0),
          losses: existing.losses + (isLoss ? 1 : 0),
          goalsFor: existing.goalsFor + goalsFor,
          goalsAgainst: existing.goalsAgainst + goalsAgainst,
          points: existing.points + points,
        },
      });
    } else {
      await (this.prisma as any).playerStatistics.create({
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

  private async createMatchHistory(
    matchId: string,
    userId: string,
    opponentId: string,
    userScore: number,
    opponentScore: number,
  ) {
    const result = userScore > opponentScore ? 'win' : userScore < opponentScore ? 'loss' : 'draw';
    const score = `${userScore}-${opponentScore}`;

    await (this.prisma as any).matchHistory.create({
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

