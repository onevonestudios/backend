import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { FileUploadService } from '../common/file-upload/file-upload.service';
import { SubmitResultDto } from './dto/submit-result.dto';
import { FileDisputeDto } from './dto/file-dispute.dto';
import { ResultStatus, MatchStatus, DisputeStatus } from '@prisma/client';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  MatchResultSubmittedEvent,
  MatchResultConfirmedEvent,
  MatchDisputeFiledEvent,
} from '../common/events';

@Injectable()
export class MatchesService {
  constructor(
    private prisma: PrismaService,
    private fileUploadService: FileUploadService,
    private eventEmitter: EventEmitter2,
  ) {}

  async submitResult(userId: string, submitResultDto: SubmitResultDto, file?: Express.Multer.File) {
    const { matchId, player1Score: p1Raw, player2Score: p2Raw } = submitResultDto;
    const player1Score = Number(p1Raw);
    const player2Score = Number(p2Raw);

    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        player1: { include: { profile: true } },
        player2: { include: { profile: true } },
        result: true,
      },
    });

    if (!match) {
      throw new NotFoundException('Match not found');
    }

    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    if (match.result && match.result.status === ResultStatus.CONFIRMED) {
      throw new BadRequestException('Match result has already been confirmed');
    }

    // Upload screenshot if provided
    let screenshotUrl: string | undefined;
    if (file) {
      screenshotUrl = await this.fileUploadService.uploadImage(file);
    }

    // Determine which player submitted (player1 or player2)
    const isPlayer1 = match.player1Id === userId;
    const submittedScore = isPlayer1 ? player1Score : player2Score;
    const opponentScore = isPlayer1 ? player2Score : player1Score;

    // Create or update result
    let result;
    if (match.result) {
      result = await this.prisma.matchResult.update({
        where: { id: match.result.id },
        data: {
          player1Score: isPlayer1 ? player1Score : match.result.player1Score,
          player2Score: isPlayer1 ? match.result.player2Score : player2Score,
          screenshotUrl: screenshotUrl || match.result.screenshotUrl,
          submittedBy: userId,
          status: ResultStatus.PENDING,
          statisticsProcessedAt: null, // Reset processing flag when result is resubmitted
        },
      });
    } else {
      result = await this.prisma.matchResult.create({
        data: {
          matchId,
          player1Score,
          player2Score,
          submittedBy: userId,
          screenshotUrl,
          status: ResultStatus.PENDING,
        },
      });

      await this.prisma.match.update({
        where: { id: matchId },
        data: {
          resultId: result.id,
          status: MatchStatus.COMPLETED,
        },
      });
    }

    return result;
  }

  async confirmResult(matchResultId: string, userId: string) {
    const result = await this.prisma.matchResult.findUnique({
      where: { id: matchResultId },
      include: {
        match: {
          include: {
            player1: true,
            player2: true,
          },
        },
      },
    });

    if (!result) {
      throw new NotFoundException('Match result not found');
    }

    if (result.match.player1Id !== userId && result.match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    if (result.status === ResultStatus.CONFIRMED) {
      throw new BadRequestException('Result has already been confirmed');
    }

    const updatedResult = await this.prisma.matchResult.update({
      where: { id: matchResultId },
      data: {
        status: ResultStatus.CONFIRMED,
        confirmedBy: userId,
        confirmedAt: new Date(),
      },
    });

    // Emit match result confirmed event
    this.eventEmitter.emit(
      'match.result.confirmed',
      new MatchResultConfirmedEvent(
        result.matchId,
        result.match.leagueId,
        result.match.seasonId,
        result.match.player1Id,
        result.match.player2Id,
        updatedResult.player1Score,
        updatedResult.player2Score,
      ),
    );

    return updatedResult;
  }

  async fileDispute(userId: string, fileDisputeDto: FileDisputeDto, file?: Express.Multer.File) {
    const { matchResultId, reason } = fileDisputeDto;

    const result = await this.prisma.matchResult.findUnique({
      where: { id: matchResultId },
      include: {
        match: {
          include: {
            player1: true,
            player2: true,
          },
        },
        dispute: true,
      },
    });

    if (!result) {
      throw new NotFoundException('Match result not found');
    }

    if (result.match.player1Id !== userId && result.match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    if (result.dispute && result.dispute.status === DisputeStatus.PENDING) {
      throw new BadRequestException('A dispute has already been filed for this match');
    }

    let evidenceUrl: string | undefined;
    if (file) {
      evidenceUrl = await this.fileUploadService.uploadImage(file);
    }

    const dispute = await this.prisma.matchDispute.create({
      data: {
        matchResultId,
        filedBy: userId,
        reason,
        evidenceUrl,
        status: DisputeStatus.PENDING,
      },
    });

    await this.prisma.matchResult.update({
      where: { id: matchResultId },
      data: {
        status: ResultStatus.DISPUTED,
      },
    });

    // TODO: Notify admins of dispute

    return dispute;
  }

  async getMatchById(matchId: string) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        player1: {
          include: {
            profile: true,
          },
        },
        player2: {
          include: {
            profile: true,
          },
        },
        result: {
          include: {
            dispute: true,
          },
        },
        league: true,
        season: true,
      },
    });

    if (!match) {
      throw new NotFoundException('Match not found');
    }

    return match;
  }

  async getMyMatches(userId: string) {
    const matches = await this.prisma.match.findMany({
      where: {
        OR: [
          { player1Id: userId },
          { player2Id: userId },
        ],
      },
      include: {
        player1: {
          include: {
            profile: true,
          },
        },
        player2: {
          include: {
            profile: true,
          },
        },
        result: true,
        league: true,
      },
      orderBy: {
        scheduledDate: 'desc',
      },
    });

    return matches;
  }

  async getLeagueMatches(leagueId: string) {
    const matches = await this.prisma.match.findMany({
      where: { leagueId },
      include: {
        player1: {
          include: {
            profile: true,
          },
        },
        player2: {
          include: {
            profile: true,
          },
        },
        result: true,
      },
      orderBy: {
        scheduledDate: 'desc',
      },
    });

    return matches;
  }

  private async updateStatistics(matchId: string, leagueId: string, seasonId: string) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        result: true,
      },
    });

    if (!match || !match.result) {
      return;
    }

    const { player1Score, player2Score } = match.result;
    const player1Id = match.player1Id;
    const player2Id = match.player2Id;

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

    if (existing) {
      await this.prisma.playerStatistics.update({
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

  private async createMatchHistory(
    matchId: string,
    userId: string,
    opponentId: string,
    userScore: number,
    opponentScore: number,
  ) {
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

  @Cron(CronExpression.EVERY_HOUR)
  async autoConfirmPendingResults() {
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const pendingResults = await this.prisma.matchResult.findMany({
      where: {
        status: ResultStatus.PENDING,
        submittedAt: {
          lte: oneDayAgo,
        },
      },
      include: {
        match: true,
      },
    });

    for (const result of pendingResults) {
      await this.prisma.matchResult.update({
        where: { id: result.id },
        data: {
          status: ResultStatus.CONFIRMED,
          confirmedBy: result.submittedBy,
          confirmedAt: new Date(),
        },
      });

      // Emit match result confirmed event for auto-confirmed results
      this.eventEmitter.emit(
        'match.result.confirmed',
        new MatchResultConfirmedEvent(
          result.matchId,
          result.match.leagueId,
          result.match.seasonId,
          result.match.player1Id,
          result.match.player2Id,
          result.player1Score,
          result.player2Score,
        ),
      );
    }
  }
}

