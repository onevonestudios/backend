import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as path from 'path';
import { PrismaService } from '../database/prisma.service';
import { FileUploadService } from '../common/file-upload/file-upload.service';
import { ConfigService } from '../config/config.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ScoreScannerService } from '../score-scanner/score-scanner.service';
import { SubmitResultDto } from './dto/submit-result.dto';
import { FileDisputeDto } from './dto/file-dispute.dto';
import type { CreateRescheduleRequestDto } from './dto/create-reschedule-request.dto';
import type { RespondRescheduleDto } from './dto/respond-reschedule.dto';
import { ResultStatus, MatchStatus, DisputeStatus, RescheduleRequestStatus } from '@prisma/client';
import { NotificationType } from '@prisma/client';
import { Cron } from '@nestjs/schedule';
import { CronSchedule } from '../common/constants/cron-schedule';
import {
  MatchResultSubmittedEvent,
  MatchResultConfirmedEvent,
  MatchDisputeFiledEvent,
  MatchDisputeResolvedEvent,
} from '../common/events';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '@prisma/client';

const OCR_AUTO_DISPUTE_WINDOW_MS = 60 * 60 * 1000;

@Injectable()
export class MatchesService {
  constructor(
    private prisma: PrismaService,
    private fileUploadService: FileUploadService,
    private scoreScannerService: ScoreScannerService,
    private eventEmitter: EventEmitter2,
    private audit: AuditService,
    private configService: ConfigService,
    private notificationsService: NotificationsService,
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
          player1Score,
          player2Score,
          screenshotUrl: screenshotUrl || match.result.screenshotUrl,
          submittedBy: userId,
          status: ResultStatus.PENDING,
          confirmedBy: null,
          confirmedAt: null,
          ocrDetectedScore: null,
          ocrFailureReason: null,
          submittedAt: new Date(),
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

    if (result.screenshotUrl) {
      const fullPath = path.join(
        process.cwd(),
        this.configService.fileUpload.uploadDest,
        path.basename(result.screenshotUrl),
      );
      const scanResult = await this.scoreScannerService.getScoreFromScreenshot(fullPath);

      if (scanResult === null) {
        // File missing or not accessible; leave result as-is
      } else if ('failureReason' in scanResult) {
        await this.prisma.matchResult.update({
          where: { id: result.id },
          data: { ocrFailureReason: scanResult.failureReason, ocrDetectedScore: null },
        });
      } else {
        const { player1Score: ocrP1, player2Score: ocrP2 } = scanResult;
        const ocrScoreStr = `${ocrP1}-${ocrP2}`;
        const scoreMatches =
          ocrP1 === player1Score && ocrP2 === player2Score;

        if (scoreMatches) {
          const updatedResult = await this.prisma.matchResult.update({
            where: { id: result.id },
            data: {
              status: ResultStatus.CONFIRMED,
              confirmedBy: userId,
              confirmedAt: new Date(),
              ocrDetectedScore: ocrScoreStr,
              ocrFailureReason: null,
            },
          });
          this.eventEmitter.emit(
            'match.result.confirmed',
            new MatchResultConfirmedEvent(
              matchId,
              match.leagueId,
              match.seasonId,
              match.player1Id,
              match.player2Id,
              player1Score,
              player2Score,
              userId,
              true,
            ),
          );
          return updatedResult;
        }

        await this.prisma.matchResult.update({
          where: { id: result.id },
          data: { ocrDetectedScore: ocrScoreStr, ocrFailureReason: null },
        });
      }
    }

    const finalResult = await this.prisma.matchResult.findUnique({
      where: { id: result.id },
    });

    const resolvedResult = finalResult ?? result;
    if (resolvedResult.status === ResultStatus.PENDING) {
      this.eventEmitter.emit(
        'match.result.submitted',
        new MatchResultSubmittedEvent(
          matchId,
          result.id,
          match.leagueId,
          match.player1Id,
          match.player2Id,
          player1Score,
          player2Score,
          userId,
        ),
      );
    }
    return resolvedResult;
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
        userId,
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

    if (result.status === ResultStatus.CONFIRMED) {
      if (!this.isOcrAutoConfirmedResult(result)) {
        throw new BadRequestException('Only OCR auto-confirmed results can be disputed after confirmation');
      }

      if (result.submittedBy === userId) {
        throw new ForbiddenException('Only the other player can dispute an OCR auto-confirmed result');
      }

      if (!result.confirmedAt || Date.now() - result.confirmedAt.getTime() > OCR_AUTO_DISPUTE_WINDOW_MS) {
        throw new BadRequestException('The dispute window for this OCR auto-confirmed result has expired');
      }
    }

    let evidenceUrl: string | undefined;
    if (file) {
      evidenceUrl = await this.fileUploadService.uploadImage(file);
    }

    const dispute = result.dispute?.status === DisputeStatus.DISMISSED
      ? await this.prisma.matchDispute.update({
          where: { id: result.dispute.id },
          data: {
            filedBy: userId,
            reason,
            evidenceUrl: evidenceUrl ?? result.dispute.evidenceUrl,
            status: DisputeStatus.PENDING,
            resolvedBy: null,
            resolvedAt: null,
            resolutionNotes: null,
          },
        })
      : await this.prisma.matchDispute.create({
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

    if (result.statisticsProcessedAt) {
      await this.revertStatisticsForMatch(result.match.id);
    }

    this.eventEmitter.emit(
      'match.dispute.filed',
      new MatchDisputeFiledEvent(dispute.id, result.match.id, userId, reason ?? ''),
    );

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
        rescheduleRequests: {
          where: { status: RescheduleRequestStatus.PENDING },
          include: {
            requestedBy: { include: { profile: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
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

  /**
   * Get current user's COMPLETED matches that need action (dashboard quick access).
   * Three lists: (1) toSubmit = no result yet, user must submit; (2) pendingApproval = user submitted, awaiting opponent confirm; (3) toConfirm = opponent submitted, user must confirm.
   */
  async getMyPendingMatchActions(userId: string) {
    const matches = await this.prisma.match.findMany({
      where: {
        OR: [{ player1Id: userId }, { player2Id: userId }],
        status: MatchStatus.COMPLETED,
        league: { status: MatchStatus.IN_PROGRESS },
      },
      include: {
        player1: { include: { profile: { select: { displayName: true } } } },
        player2: { include: { profile: { select: { displayName: true } } } },
        result: true,
        league: { select: { id: true, name: true } },
      },
      orderBy: { scheduledDate: 'asc' },
    });

    const toSubmit: { matchId: string; leagueId: string; leagueName: string; opponentName: string; scheduledDate: Date }[] = [];
    const pendingApproval: { matchId: string; leagueId: string; leagueName: string; opponentName: string; scheduledDate: Date }[] = [];
    const toConfirm: { matchId: string; resultId: string; leagueId: string; leagueName: string; opponentName: string; scheduledDate: Date; score: string }[] = [];

    for (const m of matches) {
      const opponent = m.player1Id === userId ? m.player2 : m.player1;
      const opponentName = opponent.profile?.displayName ?? 'Opponent';
      const leagueId = m.league.id;
      const leagueName = m.league.name;
      const scheduledDate = m.scheduledDate;

      if (!m.result) {
        toSubmit.push({ matchId: m.id, leagueId, leagueName, opponentName, scheduledDate });
        continue;
      }
      if (m.result.status !== ResultStatus.PENDING) {
        continue;
      }
      if (m.result.submittedBy === userId) {
        pendingApproval.push({ matchId: m.id, leagueId, leagueName, opponentName, scheduledDate });
      } else {
        const score = `${m.result.player1Score}–${m.result.player2Score}`;
        toConfirm.push({ matchId: m.id, resultId: m.result.id, leagueId, leagueName, opponentName, scheduledDate, score });
      }
    }

    return { toSubmit, pendingApproval, toConfirm };
  }

  /**
   * List disputes for admin. Optional filter by status (default: PENDING).
   */
  async getDisputes(status?: DisputeStatus) {
    const where: { status?: DisputeStatus } = {};
    if (status) {
      where.status = status;
    } else {
      where.status = DisputeStatus.PENDING;
    }

    const disputes = await this.prisma.matchDispute.findMany({
      where,
      include: {
        matchResult: {
          include: {
            match: {
              include: {
                player1: { include: { profile: true } },
                player2: { include: { profile: true } },
                league: { select: { id: true, name: true } },
              },
            },
          },
        },
        filer: { include: { profile: true } },
        resolver: { include: { profile: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return disputes;
  }

  /**
   * Resolve a dispute (admin only). Sets status to RESOLVED or DISMISSED and optionally updates match result.
   */
  async resolveDispute(
    disputeId: string,
    resolvedBy: string,
    data: { status: 'RESOLVED' | 'DISMISSED'; resolutionNotes?: string },
  ) {
    const dispute = await this.prisma.matchDispute.findUnique({
      where: { id: disputeId },
      include: { matchResult: { include: { match: true } } },
    });

    if (!dispute) {
      throw new NotFoundException('Dispute not found');
    }

    if (dispute.status !== DisputeStatus.PENDING) {
      throw new BadRequestException('Dispute is already resolved or dismissed');
    }

    const status = data.status as DisputeStatus;

    await this.prisma.$transaction(async (tx) => {
      await tx.matchDispute.update({
        where: { id: disputeId },
        data: {
          status,
          resolvedBy,
          resolvedAt: new Date(),
          resolutionNotes: data.resolutionNotes ?? null,
        },
      });
      if (status === DisputeStatus.RESOLVED) {
        await tx.matchResult.update({
          where: { id: dispute.matchResultId },
          data: { status: ResultStatus.DISPUTED },
        });
      }
      if (status === DisputeStatus.DISMISSED) {
        await tx.matchResult.update({
          where: { id: dispute.matchResultId },
          data: { status: ResultStatus.PENDING },
        });
      }
    });

    if (status === DisputeStatus.RESOLVED && dispute.matchResult?.match) {
      await this.revertStatisticsForMatch(dispute.matchResult.match.id);
    }

    const leagueId = dispute.matchResult?.match?.leagueId;
    if (leagueId) {
      this.eventEmitter.emit(
        'match.dispute.resolved',
        new MatchDisputeResolvedEvent(
          disputeId,
          dispute.filedBy,
          data.status,
          dispute.matchResult!.matchId,
          leagueId,
        ),
      );
    }

    await this.audit.log({
      actorId: resolvedBy,
      action: status === DisputeStatus.RESOLVED ? AuditAction.DISPUTE_RESOLVED : AuditAction.DISPUTE_DISMISSED,
      entityType: 'MatchDispute',
      entityId: disputeId,
      details: { matchId: dispute.matchResult!.matchId, status: data.status, resolutionNotes: data.resolutionNotes },
    });

    return this.prisma.matchDispute.findUnique({
      where: { id: disputeId },
      include: {
        matchResult: { include: { match: { include: { league: true } } } },
        filer: { include: { profile: true } },
        resolver: { include: { profile: true } },
      },
    });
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
        rescheduleRequests: {
          where: { status: RescheduleRequestStatus.PENDING },
          include: {
            requestedBy: { include: { profile: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: {
        scheduledDate: 'desc',
      },
    });

    return matches;
  }

  /**
   * Get all matches currently in progress (live). Admin only.
   */
  async getLiveMatches() {
    const matches = await this.prisma.match.findMany({
      where: { status: MatchStatus.IN_PROGRESS },
      include: {
        league: {
          select: { id: true, name: true },
        },
        player1: {
          include: { profile: { select: { displayName: true } } },
        },
        player2: {
          include: { profile: { select: { displayName: true } } },
        },
      },
      orderBy: { scheduledDate: 'asc' },
    });

    return matches.map((m) => ({
      id: m.id,
      leagueId: m.league.id,
      leagueName: m.league.name,
      player1Name: m.player1.profile?.displayName ?? 'Unknown',
      player2Name: m.player2.profile?.displayName ?? 'Unknown',
      scheduledDate: m.scheduledDate,
    }));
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

  /**
   * If the match result had statistics applied, revert them (subtract from both players,
   * delete match history) and clear statisticsProcessedAt so the match is no longer in standings.
   */
  private async revertStatisticsForMatch(matchId: string) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: { result: true },
    });
    if (!match?.result?.statisticsProcessedAt) {
      return;
    }
    const { result } = match;
    await this.reverseStatistics(
      matchId,
      match.leagueId,
      match.seasonId,
      match.player1Id,
      match.player2Id,
      result.player1Score,
      result.player2Score,
    );
    await this.prisma.matchResult.update({
      where: { id: result.id },
      data: { statisticsProcessedAt: null },
    });
  }

  /**
   * Reverse statistics for a match (subtract from both players, delete match history).
   * Used when a dispute is filed or upheld so the match no longer counts in standings.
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
    await this.revertPlayerStatistics(
      player1Id,
      leagueId,
      seasonId,
      player1Score,
      player2Score,
    );
    await this.revertPlayerStatistics(
      player2Id,
      leagueId,
      seasonId,
      player2Score,
      player1Score,
    );
    await this.prisma.matchHistory.deleteMany({
      where: { matchId },
    });
  }

  private async revertPlayerStatistics(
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

    if (!existing) {
      return;
    }

    const isWin = goalsFor > goalsAgainst;
    const isDraw = goalsFor === goalsAgainst;
    const isLoss = goalsFor < goalsAgainst;
    const points = isWin ? 3 : isDraw ? 1 : 0;

    const newMatchesPlayed = Math.max(0, existing.matchesPlayed - 1);
    const newWins = Math.max(0, existing.wins - (isWin ? 1 : 0));
    const newDraws = Math.max(0, existing.draws - (isDraw ? 1 : 0));
    const newLosses = Math.max(0, existing.losses - (isLoss ? 1 : 0));
    const newGoalsFor = Math.max(0, existing.goalsFor - goalsFor);
    const newGoalsAgainst = Math.max(0, existing.goalsAgainst - goalsAgainst);
    const newPoints = Math.max(0, existing.points - points);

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
  }

  @Cron(CronSchedule.EVERY_HOUR)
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
          result.submittedBy,
        ),
      );
    }
  }

  private readonly RESCHEDULE_WINDOW_MS = 24 * 60 * 60 * 1000;

  private isOcrAutoConfirmedResult(result: {
    status: ResultStatus;
    screenshotUrl: string | null;
    submittedBy: string;
    confirmedBy: string | null;
    confirmedAt: Date | null;
    ocrDetectedScore: string | null;
    player1Score: number;
    player2Score: number;
  }): boolean {
    if (result.status !== ResultStatus.CONFIRMED || !result.screenshotUrl) {
      return false;
    }

    if (!result.confirmedBy || result.confirmedBy !== result.submittedBy || !result.confirmedAt) {
      return false;
    }

    return result.ocrDetectedScore === `${result.player1Score}-${result.player2Score}`;
  }

  async createRescheduleRequest(matchId: string, userId: string, dto: CreateRescheduleRequestDto) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        player1: { include: { profile: true } },
        player2: { include: { profile: true } },
        league: true,
        season: true,
        rescheduleRequests: { where: { status: RescheduleRequestStatus.PENDING }, take: 1 },
      },
    });

    if (!match) {
      throw new NotFoundException('Match not found');
    }

    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    if (match.status !== MatchStatus.SCHEDULED) {
      throw new BadRequestException('Only scheduled matches can be rescheduled');
    }

    const now = new Date();
    const minRequestTime = new Date(match.scheduledDate.getTime() - this.RESCHEDULE_WINDOW_MS);
    if (now.getTime() >= minRequestTime.getTime()) {
      throw new BadRequestException(
        'Reschedule requests must be made at least 24 hours before kick-off',
      );
    }

    if (match.rescheduleRequests.length > 0) {
      throw new BadRequestException('A reschedule request is already pending for this match');
    }

    const proposedDate = new Date(dto.proposedScheduledDate);
    if (proposedDate.getTime() <= now.getTime()) {
      throw new BadRequestException('Proposed date must be in the future');
    }

    // Use league's season dates (same as shown on league page / bulk update) so reschedule window matches admin-configured duration
    const league = match.league as { seasonStartDate: Date; seasonEndDate: Date };
    if (league?.seasonStartDate) {
      const seasonStartOfDay = new Date(league.seasonStartDate);
      seasonStartOfDay.setUTCHours(0, 0, 0, 0);
      if (proposedDate < seasonStartOfDay) {
        throw new BadRequestException('Proposed date must be on or after the season start');
      }
    }
    if (league?.seasonEndDate) {
      const seasonEndOfDay = new Date(league.seasonEndDate);
      seasonEndOfDay.setUTCHours(23, 59, 59, 999);
      if (proposedDate > seasonEndOfDay) {
        throw new BadRequestException('Proposed date must be on or before the season end');
      }
    }

    const opponentId = match.player1Id === userId ? match.player2Id : match.player1Id;
    const requesterName =
      match.player1Id === userId
        ? match.player1.profile?.displayName ?? match.player1.email ?? 'Opponent'
        : match.player2.profile?.displayName ?? match.player2.email ?? 'Opponent';

    const request = await this.prisma.matchRescheduleRequest.create({
      data: {
        matchId,
        requestedById: userId,
        proposedScheduledDate: proposedDate,
        status: RescheduleRequestStatus.PENDING,
      },
      include: {
        requestedBy: { include: { profile: true } },
      },
    });

    const frontendUrl = this.configService.app.frontendUrl ?? '';
    const leagueUrl = `${frontendUrl}/league/${match.leagueId}`;
    const proposedAt = proposedDate.toLocaleString('en-GB', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });

    await this.notificationsService.create({
      userId: opponentId,
      type: NotificationType.MATCH_RESCHEDULE_REQUESTED,
      title: 'Match reschedule requested',
      body: `${requesterName} requested to reschedule your league match to ${proposedAt}. Open the league to approve or reject.`,
      linkUrl: leagueUrl,
      metadata: { matchId, requestId: request.id },
    });

    return request;
  }

  async getRescheduleRequestForMatch(matchId: string, userId: string) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        rescheduleRequests: {
          where: { status: RescheduleRequestStatus.PENDING },
          include: { requestedBy: { include: { profile: true } } },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!match) {
      throw new NotFoundException('Match not found');
    }

    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    return match.rescheduleRequests[0] ?? null;
  }

  async respondToRescheduleRequest(requestId: string, userId: string, dto: RespondRescheduleDto) {
    const request = await this.prisma.matchRescheduleRequest.findUnique({
      where: { id: requestId },
      include: {
        match: {
          include: {
            player1: { include: { profile: true } },
            player2: { include: { profile: true } },
            league: true,
          },
        },
        requestedBy: { include: { profile: true } },
      },
    });

    if (!request) {
      throw new NotFoundException('Reschedule request not found');
    }

    if (!request.match || !request.matchId) {
      throw new NotFoundException('Match not found for this reschedule request');
    }

    const matchId = request.matchId;

    if (request.status !== RescheduleRequestStatus.PENDING) {
      throw new BadRequestException('This request has already been responded to');
    }

    const opponentOfRequester =
      request.match.player1Id === request.requestedById
        ? request.match.player2Id
        : request.match.player1Id;
    if (userId !== opponentOfRequester) {
      throw new ForbiddenException('Only the opponent can approve or reject the reschedule request');
    }

    const now = new Date();

    if (dto.action === 'APPROVE') {
      await this.prisma.$transaction(async (tx) => {
        await tx.match.update({
          where: { id: matchId },
          data: { scheduledDate: request.proposedScheduledDate },
        });
        await tx.matchRescheduleRequest.update({
          where: { id: requestId },
          data: {
            status: RescheduleRequestStatus.APPROVED,
            respondedById: userId,
            respondedAt: now,
          },
        });
        await tx.matchReminderSent.deleteMany({
          where: { matchId },
        });
      });

      const requesterName =
        request.requestedBy.profile?.displayName ??
        request.requestedBy.email ??
        'Opponent';
      const frontendUrl = this.configService.app.frontendUrl ?? '';
      const leagueUrl = `${frontendUrl}/league/${request.match.leagueId}`;
      const newAt = request.proposedScheduledDate.toLocaleString('en-GB', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });

      await this.notificationsService.create({
        userId: request.requestedById,
        type: NotificationType.MATCH_RESCHEDULE_APPROVED,
        title: 'Reschedule approved',
        body: `Your opponent approved the new time: ${newAt}.`,
        linkUrl: leagueUrl,
        metadata: { matchId },
      });

      return { status: 'APPROVED', matchId };
    }

    await this.prisma.matchRescheduleRequest.update({
      where: { id: requestId },
      data: {
        status: RescheduleRequestStatus.REJECTED,
        respondedById: userId,
        respondedAt: now,
        rejectionReason: dto.rejectionReason ?? null,
      },
    });

    await this.notificationsService.create({
      userId: request.requestedById,
      type: NotificationType.MATCH_RESCHEDULE_REJECTED,
      title: 'Reschedule rejected',
      body: dto.rejectionReason
        ? `Your opponent declined the reschedule: ${dto.rejectionReason}`
        : 'Your opponent declined the reschedule request.',
      linkUrl: `${this.configService.app.frontendUrl ?? ''}/league/${request.match.leagueId}`,
      metadata: { matchId },
    });

    return { status: 'REJECTED', matchId };
  }
}

